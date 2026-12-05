import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readRequiredEnv } from "./env";
import { errorResponse, jsonResponse, resolveClientIp } from "./http";
import type { Logger } from "./logger";
import {
  buildChallenge,
  buildProofMessage,
  CHECKOUT_PROOF_DIFFICULTY_BITS,
  CHECKOUT_PROOF_TTL_SECONDS,
  countLeadingZeroBits,
  parseProofHeader,
} from "./proofFormat";
import { buildRateLimitHeaders, CHALLENGE_RATE_LIMIT_PER_IP, type RateLimiter } from "./rateLimit";
import { attemptRedisOperation, type RedisOutcome } from "./redis";

export type ProofRejection = "bukti_tidak_valid" | "bukti_kedaluwarsa" | "bukti_terpakai";

export type ProofVerification = { readonly ok: true } | { readonly ok: false; readonly reason: ProofRejection };

export type NonceClaim = "baru" | "sama" | "lain";

export interface ProofNonceStore {
  readonly claim: (nonce: string, owner: string, ttlSeconds: number) => Promise<RedisOutcome<NonceClaim>>;
}

export interface CheckoutProofVerifier {
  readonly verify: (headerValue: string | null, idempotencyKey: string) => Promise<ProofVerification>;
}

export interface IssuedChallenge {
  readonly challenge: string;
  readonly signature: string;
  readonly difficultyBits: number;
  readonly expiresAtEpochSeconds: number;
}

const PROOF_SECRET_LABEL = "quickorder.checkout-proof.v1";

export const CLAIM_NONCE_SCRIPT = `
local existing = redis.call('GET', KEYS[1])
if not existing then
  redis.call('SET', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[2]))
  return 'baru'
end
if existing == ARGV[1] then
  return 'sama'
end
return 'lain'
`;

export function deriveProofSecret(serviceRoleKey: string): Buffer {
  return createHmac("sha256", serviceRoleKey).update(PROOF_SECRET_LABEL).digest();
}

export function readProofSecret(): Buffer {
  return deriveProofSecret(readRequiredEnv("SUPABASE_SERVICE_ROLE_KEY"));
}

export function signChallenge(secret: Buffer, challenge: string): string {
  return createHmac("sha256", secret).update(challenge).digest("base64url");
}

export function hashProofMessage(challenge: string, counter: number): Buffer {
  return createHash("sha256").update(buildProofMessage(challenge, counter)).digest();
}

export function issueChallenge(
  secret: Buffer,
  nowEpochSeconds: number,
  difficultyBits: number = CHECKOUT_PROOF_DIFFICULTY_BITS,
): IssuedChallenge {
  const expiresAtEpochSeconds = nowEpochSeconds + CHECKOUT_PROOF_TTL_SECONDS;
  const challenge = buildChallenge(randomBytes(16).toString("hex"), difficultyBits, expiresAtEpochSeconds);
  return { challenge, signature: signChallenge(secret, challenge), difficultyBits, expiresAtEpochSeconds };
}

function signaturesMatch(expected: string, received: string): boolean {
  const expectedBytes = Buffer.from(expected);
  const receivedBytes = Buffer.from(received);
  return expectedBytes.length === receivedBytes.length && timingSafeEqual(expectedBytes, receivedBytes);
}

export interface CheckoutProofVerifierOptions {
  readonly secret: Buffer;
  readonly nonceStore: ProofNonceStore;
  readonly nowEpochSeconds: () => number;
  readonly minimumDifficultyBits?: number;
  readonly logger: Logger;
}

export function createCheckoutProofVerifier(options: CheckoutProofVerifierOptions): CheckoutProofVerifier {
  const minimumDifficultyBits = options.minimumDifficultyBits ?? CHECKOUT_PROOF_DIFFICULTY_BITS;
  return {
    verify: async (headerValue, idempotencyKey) => {
      const proof = parseProofHeader(headerValue);
      if (proof === null || proof.difficultyBits < minimumDifficultyBits) {
        return { ok: false, reason: "bukti_tidak_valid" };
      }
      if (!signaturesMatch(signChallenge(options.secret, proof.challenge), proof.signature)) {
        return { ok: false, reason: "bukti_tidak_valid" };
      }
      const remainingSeconds = proof.expiresAtEpochSeconds - options.nowEpochSeconds();
      if (remainingSeconds <= 0) {
        return { ok: false, reason: "bukti_kedaluwarsa" };
      }
      if (countLeadingZeroBits(hashProofMessage(proof.challenge, proof.counter)) < proof.difficultyBits) {
        return { ok: false, reason: "bukti_tidak_valid" };
      }
      const claim = await options.nonceStore.claim(proof.nonce, idempotencyKey.toLowerCase(), remainingSeconds);
      if (!claim.available) {
        options.logger.warning("checkout_proof_replay_check_skipped", { reason: "redis_unavailable" });
        return { ok: true };
      }
      return claim.value === "lain" ? { ok: false, reason: "bukti_terpakai" } : { ok: true };
    },
  };
}

export function createRedisProofNonceStore(logger: Logger): ProofNonceStore {
  return {
    claim: (nonce, owner, ttlSeconds) =>
      attemptRedisOperation(
        "checkout_proof_claim",
        async (redis) => {
          const reply = await redis.eval<[string, string], string>(
            CLAIM_NONCE_SCRIPT,
            [`bukti:${nonce}`],
            [owner, String(Math.max(1, Math.ceil(ttlSeconds)))],
          );
          return reply === "baru" || reply === "sama" ? reply : "lain";
        },
        logger,
      ),
  };
}

export interface ChallengeDependencies {
  readonly secret: Buffer;
  readonly rateLimiter: RateLimiter;
  readonly nowEpochSeconds: () => number;
  readonly logger: Logger;
}

export async function handleIssueChallenge(
  request: Request,
  requestId: string,
  dependencies: ChallengeDependencies,
): Promise<Response> {
  const rateOutcome = await dependencies.rateLimiter.consume(resolveClientIp(request), CHALLENGE_RATE_LIMIT_PER_IP);
  if (rateOutcome.available && !rateOutcome.value.allowed) {
    return errorResponse(requestId, 429, "rate_limited", "Terlalu sering. Tunggu sebentar lalu coba lagi.", {
      headers: buildRateLimitHeaders(rateOutcome.value),
    });
  }
  const issued = issueChallenge(dependencies.secret, dependencies.nowEpochSeconds());
  return jsonResponse(
    {
      tantangan: issued.challenge,
      tanda_tangan: issued.signature,
      kesulitan: issued.difficultyBits,
      kedaluwarsa: issued.expiresAtEpochSeconds,
    },
    { status: 200, requestId },
  );
}
