import { describe, expect, it } from "vitest";
import {
  createCheckoutProofVerifier,
  deriveProofSecret,
  handleIssueChallenge,
  hashProofMessage,
  issueChallenge,
  type NonceClaim,
  type ProofNonceStore,
} from "../lib/checkoutProof";
import type { Logger, LogFields } from "../lib/logger";
import {
  buildChallenge,
  CHECKOUT_PROOF_DIFFICULTY_BITS,
  CHECKOUT_PROOF_TTL_SECONDS,
  countLeadingZeroBits,
  formatProofHeader,
  parseChallenge,
  parseProofHeader,
} from "../lib/proofFormat";
import { findProofCounter, isProofFresh, parseChallengeTicket, ProofAbortedError, solveChallenge } from "../lib/proofSolver";
import type { RateLimitDecision, RateLimiter } from "../lib/rateLimit";
import type { RedisOutcome } from "../lib/redis";

const NOW = 1_765_000_000;
const SECRET = deriveProofSecret("kunci-service-role-uji");
const IDEMPOTENCY_KEY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function createRecordingLogger(): Logger & { readonly events: string[] } {
  const events: string[] = [];
  const record = (event: string, _fields: LogFields = {}): void => {
    events.push(event);
  };
  return { events, info: record, warning: record, error: record, critical: record, security: record, business: record, incident: record };
}

function createNonceStore(available = true): ProofNonceStore & { readonly owners: Map<string, string> } {
  const owners = new Map<string, string>();
  return {
    owners,
    claim: async (nonce, owner): Promise<RedisOutcome<NonceClaim>> => {
      if (!available) {
        return { available: false };
      }
      const existingOwner = owners.get(nonce);
      if (existingOwner === undefined) {
        owners.set(nonce, owner);
        return { available: true, value: "baru" };
      }
      return { available: true, value: existingOwner === owner ? "sama" : "lain" };
    },
  };
}

function solvedHeader(difficultyBits: number, now = NOW): string {
  const issued = issueChallenge(SECRET, now, difficultyBits);
  const counter = findProofCounter(issued.challenge, difficultyBits, 0, 5_000_000);
  if (counter === null) {
    throw new Error("tidak ketemu");
  }
  return formatProofHeader(issued.challenge, issued.signature, counter);
}

describe("format bukti anti-spam", () => {
  it("menghitung bit nol di depan hash", () => {
    expect(countLeadingZeroBits(new Uint8Array([0, 0, 0b0001_0000]))).toBe(19);
    expect(countLeadingZeroBits(new Uint8Array([0b1000_0000]))).toBe(0);
    expect(countLeadingZeroBits(new Uint8Array([0, 0]))).toBe(16);
  });

  it("membaca tantangan dan header bukti, menolak bentuk rusak", () => {
    const challenge = buildChallenge("0123456789abcdef0123456789abcdef", 16, NOW);
    expect(parseChallenge(challenge)).toEqual({
      challenge,
      nonce: "0123456789abcdef0123456789abcdef",
      difficultyBits: 16,
      expiresAtEpochSeconds: NOW,
    });
    expect(parseChallenge("v2.0123456789abcdef0123456789abcdef.16.1")).toBeNull();
    expect(parseChallenge("v1.XYZ.16.1")).toBeNull();
    expect(parseChallenge("v1.0123456789abcdef0123456789abcdef.30.1")).toBeNull();
    expect(parseChallenge("v1.0123456789abcdef0123456789abcdef.4.1")).toBeNull();
    const signature = "A".repeat(43);
    expect(parseProofHeader(formatProofHeader(challenge, signature, 42))).toMatchObject({ signature, counter: 42 });
    expect(parseProofHeader(null)).toBeNull();
    expect(parseProofHeader(`${challenge}.${signature}`)).toBeNull();
    expect(parseProofHeader(`${challenge}.${signature}.99999999999`)).toBeNull();
    expect(parseProofHeader(`${challenge}.pendek.1`)).toBeNull();
    expect(parseProofHeader("x".repeat(200))).toBeNull();
  });
});

describe("verifikasi bukti anti-spam di server", () => {
  it("menerima bukti asli, lalu menerima ulang untuk idempotency key yang sama tapi menolak key lain", async () => {
    const nonceStore = createNonceStore();
    const verifier = createCheckoutProofVerifier({
      secret: SECRET,
      nonceStore,
      nowEpochSeconds: () => NOW,
      minimumDifficultyBits: 10,
      logger: createRecordingLogger(),
    });
    const header = solvedHeader(10);
    expect(await verifier.verify(header, IDEMPOTENCY_KEY)).toEqual({ ok: true });
    expect(await verifier.verify(header, IDEMPOTENCY_KEY.toUpperCase())).toEqual({ ok: true });
    expect(await verifier.verify(header, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")).toEqual({ ok: false, reason: "bukti_terpakai" });
  });

  it("menolak tanpa header, tanda tangan palsu, kesulitan terlalu rendah, hash belum memenuhi, dan kedaluwarsa", async () => {
    const verifier = createCheckoutProofVerifier({
      secret: SECRET,
      nonceStore: createNonceStore(),
      nowEpochSeconds: () => NOW,
      minimumDifficultyBits: 10,
      logger: createRecordingLogger(),
    });
    expect(await verifier.verify(null, IDEMPOTENCY_KEY)).toEqual({ ok: false, reason: "bukti_tidak_valid" });
    const forged = issueChallenge(deriveProofSecret("kunci-lain"), NOW, 10);
    const forgedCounter = findProofCounter(forged.challenge, 10, 0, 5_000_000) ?? 0;
    expect(await verifier.verify(formatProofHeader(forged.challenge, forged.signature, forgedCounter), IDEMPOTENCY_KEY)).toEqual({
      ok: false,
      reason: "bukti_tidak_valid",
    });
    expect(await verifier.verify(solvedHeader(8), IDEMPOTENCY_KEY)).toEqual({ ok: false, reason: "bukti_tidak_valid" });
    const unsolved = issueChallenge(SECRET, NOW, 20);
    const failingCounter = [0, 1, 2, 3, 4].find(
      (counter) => countLeadingZeroBits(hashProofMessage(unsolved.challenge, counter)) < 20,
    );
    expect(
      await verifier.verify(formatProofHeader(unsolved.challenge, unsolved.signature, failingCounter ?? 0), IDEMPOTENCY_KEY),
    ).toEqual({ ok: false, reason: "bukti_tidak_valid" });
    expect(await verifier.verify(solvedHeader(10, NOW - CHECKOUT_PROOF_TTL_SECONDS), IDEMPOTENCY_KEY)).toEqual({
      ok: false,
      reason: "bukti_kedaluwarsa",
    });
  });

  it("tetap menerima bukti valid saat Redis mati dan mencatat peringatan", async () => {
    const logger = createRecordingLogger();
    const verifier = createCheckoutProofVerifier({
      secret: SECRET,
      nonceStore: createNonceStore(false),
      nowEpochSeconds: () => NOW,
      minimumDifficultyBits: 10,
      logger,
    });
    expect(await verifier.verify(solvedHeader(10), IDEMPOTENCY_KEY)).toEqual({ ok: true });
    expect(logger.events).toContain("checkout_proof_replay_check_skipped");
  });

  it("kesulitan default 16 bit dipakai server", () => {
    expect(CHECKOUT_PROOF_DIFFICULTY_BITS).toBe(16);
    expect(issueChallenge(SECRET, NOW).difficultyBits).toBe(16);
  });
});

describe("endpoint tantangan", () => {
  const limiter = (allowed: boolean): RateLimiter => ({
    consume: async (): Promise<RedisOutcome<RateLimitDecision>> => ({
      available: true,
      value: { allowed, limit: 30, remaining: allowed ? 29 : 0, resetAtEpochMs: 0, retryAfterSeconds: 10 },
    }),
  });

  it("GET /api/orders/tantangan memberi tantangan bertanda tangan yang bisa dipecahkan browser", async () => {
    const response = await handleIssueChallenge(new Request("https://mie-bara.vercel.app/api/orders/tantangan"), "req-1", {
      secret: SECRET,
      rateLimiter: limiter(true),
      nowEpochSeconds: () => NOW,
      logger: createRecordingLogger(),
    });
    expect(response.status).toBe(200);
    const ticket = parseChallengeTicket(await response.json());
    expect(ticket).toMatchObject({ difficultyBits: 16, expiresAtEpochSeconds: NOW + CHECKOUT_PROOF_TTL_SECONDS });
    expect(parseChallengeTicket({ tantangan: ticket?.challenge, tanda_tangan: "x", kesulitan: 12, kedaluwarsa: 1 })).toBeNull();
    expect(parseChallengeTicket(null)).toBeNull();
  });

  it("GET /api/orders/tantangan kena rate limit 429", async () => {
    const response = await handleIssueChallenge(new Request("https://mie-bara.vercel.app/api/orders/tantangan"), "req-2", {
      secret: SECRET,
      rateLimiter: limiter(false),
      nowEpochSeconds: () => NOW,
      logger: createRecordingLogger(),
    });
    expect(response.status).toBe(429);
  });
});

describe("pemecah bukti di browser", () => {
  it("memecahkan tantangan asli dan hasilnya diterima server", async () => {
    const issued = issueChallenge(SECRET, NOW, 10);
    const proof = await solveChallenge(issued, new AbortController().signal);
    const verifier = createCheckoutProofVerifier({
      secret: SECRET,
      nonceStore: createNonceStore(),
      nowEpochSeconds: () => NOW,
      minimumDifficultyBits: 10,
      logger: createRecordingLogger(),
    });
    expect(await verifier.verify(proof.header, IDEMPOTENCY_KEY)).toEqual({ ok: true });
    expect(isProofFresh(proof, NOW)).toBe(true);
    expect(isProofFresh(proof, NOW + CHECKOUT_PROOF_TTL_SECONDS - 10)).toBe(false);
  });

  it("berhenti saat dibatalkan", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(solveChallenge(issueChallenge(SECRET, NOW, 20), controller.signal)).rejects.toBeInstanceOf(ProofAbortedError);
  });
});
