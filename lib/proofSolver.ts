import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import {
  buildProofMessage,
  CHECKOUT_PROOF_MAX_COUNTER,
  countLeadingZeroBits,
  formatProofHeader,
  parseChallenge,
} from "./proofFormat";

export interface ChallengeTicket {
  readonly challenge: string;
  readonly signature: string;
  readonly difficultyBits: number;
  readonly expiresAtEpochSeconds: number;
}

export interface SolvedProof {
  readonly header: string;
  readonly expiresAtEpochSeconds: number;
}

export class ProofAbortedError extends Error {
  constructor() {
    super("proof_aborted");
    this.name = "ProofAbortedError";
  }
}

const HASHES_PER_SLICE = 4_000;
const SAFETY_MARGIN_SECONDS = 30;
const CHALLENGE_REQUEST_TIMEOUT_MS = 8_000;

export function parseChallengeTicket(payload: unknown): ChallengeTicket | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  const record = payload as {
    readonly tantangan?: unknown;
    readonly tanda_tangan?: unknown;
    readonly kesulitan?: unknown;
    readonly kedaluwarsa?: unknown;
  };
  if (typeof record.tantangan !== "string" || typeof record.tanda_tangan !== "string") {
    return null;
  }
  const parsed = parseChallenge(record.tantangan);
  if (parsed === null || record.kesulitan !== parsed.difficultyBits || record.kedaluwarsa !== parsed.expiresAtEpochSeconds) {
    return null;
  }
  return {
    challenge: parsed.challenge,
    signature: record.tanda_tangan,
    difficultyBits: parsed.difficultyBits,
    expiresAtEpochSeconds: parsed.expiresAtEpochSeconds,
  };
}

export function isProofFresh(proof: SolvedProof, nowEpochSeconds: number): boolean {
  return proof.expiresAtEpochSeconds - nowEpochSeconds > SAFETY_MARGIN_SECONDS;
}

export function findProofCounter(challenge: string, difficultyBits: number, startCounter: number, endCounter: number): number | null {
  for (let counter = startCounter; counter < endCounter; counter += 1) {
    if (countLeadingZeroBits(sha256(utf8ToBytes(buildProofMessage(challenge, counter)))) >= difficultyBits) {
      return counter;
    }
  }
  return null;
}

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

export async function solveChallenge(ticket: ChallengeTicket, signal: AbortSignal): Promise<SolvedProof> {
  for (let sliceStart = 0; sliceStart <= CHECKOUT_PROOF_MAX_COUNTER; sliceStart += HASHES_PER_SLICE) {
    if (signal.aborted) {
      throw new ProofAbortedError();
    }
    const counter = findProofCounter(
      ticket.challenge,
      ticket.difficultyBits,
      sliceStart,
      Math.min(sliceStart + HASHES_PER_SLICE, CHECKOUT_PROOF_MAX_COUNTER + 1),
    );
    if (counter !== null) {
      return { header: formatProofHeader(ticket.challenge, ticket.signature, counter), expiresAtEpochSeconds: ticket.expiresAtEpochSeconds };
    }
    await yieldToBrowser();
  }
  throw new ProofAbortedError();
}

export async function prepareCheckoutProof(signal: AbortSignal): Promise<SolvedProof> {
  const requestController = new AbortController();
  const abortRequest = (): void => {
    requestController.abort();
  };
  signal.addEventListener("abort", abortRequest);
  const timeoutHandle = setTimeout(abortRequest, CHALLENGE_REQUEST_TIMEOUT_MS);
  let ticket: ChallengeTicket | null;
  try {
    const response = await fetch("/api/orders/tantangan", { cache: "no-store", signal: requestController.signal });
    ticket = response.ok ? parseChallengeTicket(await response.json()) : null;
  } finally {
    clearTimeout(timeoutHandle);
    signal.removeEventListener("abort", abortRequest);
  }
  if (ticket === null) {
    throw new ProofAbortedError();
  }
  return solveChallenge(ticket, signal);
}
