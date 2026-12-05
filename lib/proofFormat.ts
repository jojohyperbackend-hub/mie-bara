export const CHECKOUT_PROOF_VERSION = "v1";
export const CHECKOUT_PROOF_HEADER = "x-checkout-proof";
export const CHECKOUT_PROOF_DIFFICULTY_BITS = 16;
export const CHECKOUT_PROOF_MIN_DIFFICULTY_BITS = 8;
export const CHECKOUT_PROOF_MAX_DIFFICULTY_BITS = 24;
export const CHECKOUT_PROOF_TTL_SECONDS = 600;
export const CHECKOUT_PROOF_MAX_COUNTER = 50_000_000;

const NONCE_PATTERN = /^[0-9a-f]{32}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const DECIMAL_PATTERN = /^(0|[1-9][0-9]{0,9})$/;

export interface ParsedChallenge {
  readonly challenge: string;
  readonly nonce: string;
  readonly difficultyBits: number;
  readonly expiresAtEpochSeconds: number;
}

export interface ParsedProof extends ParsedChallenge {
  readonly signature: string;
  readonly counter: number;
}

export function buildChallenge(nonce: string, difficultyBits: number, expiresAtEpochSeconds: number): string {
  return `${CHECKOUT_PROOF_VERSION}.${nonce}.${difficultyBits}.${expiresAtEpochSeconds}`;
}

export function buildProofMessage(challenge: string, counter: number): string {
  return `${challenge}.${counter}`;
}

export function formatProofHeader(challenge: string, signature: string, counter: number): string {
  return `${challenge}.${signature}.${counter}`;
}

export function parseChallenge(challenge: string): ParsedChallenge | null {
  const parts = challenge.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const [version, nonce, difficultyText, expiresText] = parts;
  if (
    version !== CHECKOUT_PROOF_VERSION ||
    nonce === undefined ||
    !NONCE_PATTERN.test(nonce) ||
    difficultyText === undefined ||
    !DECIMAL_PATTERN.test(difficultyText) ||
    expiresText === undefined ||
    !DECIMAL_PATTERN.test(expiresText)
  ) {
    return null;
  }
  const difficultyBits = Number(difficultyText);
  if (difficultyBits < CHECKOUT_PROOF_MIN_DIFFICULTY_BITS || difficultyBits > CHECKOUT_PROOF_MAX_DIFFICULTY_BITS) {
    return null;
  }
  return { challenge, nonce, difficultyBits, expiresAtEpochSeconds: Number(expiresText) };
}

export function parseProofHeader(headerValue: string | null): ParsedProof | null {
  if (headerValue === null || headerValue.length > 160) {
    return null;
  }
  const parts = headerValue.split(".");
  if (parts.length !== 6) {
    return null;
  }
  const signature = parts[4];
  const counterText = parts[5];
  if (signature === undefined || !SIGNATURE_PATTERN.test(signature) || counterText === undefined || !DECIMAL_PATTERN.test(counterText)) {
    return null;
  }
  const counter = Number(counterText);
  if (counter > CHECKOUT_PROOF_MAX_COUNTER) {
    return null;
  }
  const parsedChallenge = parseChallenge(parts.slice(0, 4).join("."));
  return parsedChallenge === null ? null : { ...parsedChallenge, signature, counter };
}

export function countLeadingZeroBits(bytes: Uint8Array): number {
  let zeroBits = 0;
  for (const byte of bytes) {
    if (byte === 0) {
      zeroBits += 8;
      continue;
    }
    return zeroBits + Math.clz32(byte) - 24;
  }
  return zeroBits;
}
