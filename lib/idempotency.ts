import type { Logger } from "./logger";
import { attemptRedisOperation, type RedisOutcome } from "./redis";
import { UUID_V4_PATTERN } from "./http";

export const IDEMPOTENCY_RESULT_TTL_SECONDS = 60;
export const IDEMPOTENCY_LOCK_TTL_MS = 10_000;
export const IDEMPOTENCY_WAIT_TIMEOUT_MS = 3_000;
export const IDEMPOTENCY_POLL_INTERVAL_MS = 150;
export const IDEMPOTENCY_KEY_MAX_LENGTH = 36;

export interface IdempotencyStore {
  readonly readResult: (idempotencyKey: string) => Promise<RedisOutcome<string | null>>;
  readonly acquireLock: (idempotencyKey: string, lockToken: string, ttlMs: number) => Promise<RedisOutcome<boolean>>;
  readonly writeResult: (idempotencyKey: string, serializedResult: string, ttlSeconds: number) => Promise<RedisOutcome<true>>;
  readonly releaseLock: (idempotencyKey: string, lockToken: string) => Promise<RedisOutcome<true>>;
}

export type IdempotentExecution<TResult> =
  | { readonly kind: "fresh"; readonly result: TResult; readonly protectedByIdempotency: boolean }
  | { readonly kind: "replayed"; readonly result: TResult }
  | { readonly kind: "in_progress" };

export interface ExecuteIdempotentlyParameters<TResult> {
  readonly store: IdempotencyStore;
  readonly idempotencyKey: string;
  readonly execute: () => Promise<TResult>;
  readonly serialize: (result: TResult) => string;
  readonly deserialize: (serializedResult: string) => TResult | null;
  readonly logger: Logger;
  readonly sleep: (durationMs: number) => Promise<void>;
  readonly nowEpochMs: () => number;
}

export function isValidIdempotencyKey(candidate: string | null): candidate is string {
  return candidate !== null && candidate.length === IDEMPOTENCY_KEY_MAX_LENGTH && UUID_V4_PATTERN.test(candidate);
}

export function buildIdempotencyResultKey(idempotencyKey: string): string {
  return `idem:${idempotencyKey.toLowerCase()}`;
}

export function buildIdempotencyLockKey(idempotencyKey: string): string {
  return `idem:lock:${idempotencyKey.toLowerCase()}`;
}

export const RELEASE_LOCK_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

function readReplay<TResult>(
  outcome: RedisOutcome<string | null>,
  deserialize: (serializedResult: string) => TResult | null,
): TResult | null {
  if (!outcome.available || outcome.value === null) {
    return null;
  }
  return deserialize(outcome.value);
}

async function runAsOwner<TResult>(
  parameters: ExecuteIdempotentlyParameters<TResult>,
  lockToken: string,
): Promise<IdempotentExecution<TResult>> {
  const { store, idempotencyKey, execute, serialize, logger } = parameters;
  try {
    const result = await execute();
    const writeOutcome = await store.writeResult(idempotencyKey, serialize(result), IDEMPOTENCY_RESULT_TTL_SECONDS);
    if (!writeOutcome.available) {
      logger.incident("idempotency_result_not_persisted", { reason: "redis_unavailable" });
    }
    return { kind: "fresh", result, protectedByIdempotency: writeOutcome.available };
  } finally {
    await store.releaseLock(idempotencyKey, lockToken);
  }
}

export async function executeIdempotently<TResult>(
  parameters: ExecuteIdempotentlyParameters<TResult>,
): Promise<IdempotentExecution<TResult>> {
  const { store, idempotencyKey, execute, deserialize, logger, sleep, nowEpochMs } = parameters;

  const initialRead = await store.readResult(idempotencyKey);
  if (!initialRead.available) {
    logger.incident("idempotency_degraded_mode", { stage: "read_result" });
    const result = await execute();
    return { kind: "fresh", result, protectedByIdempotency: false };
  }
  const initialReplay = readReplay(initialRead, deserialize);
  if (initialReplay !== null) {
    return { kind: "replayed", result: initialReplay };
  }

  const lockToken = globalThis.crypto.randomUUID();
  const waitDeadline = nowEpochMs() + IDEMPOTENCY_WAIT_TIMEOUT_MS;

  for (;;) {
    const lockOutcome = await store.acquireLock(idempotencyKey, lockToken, IDEMPOTENCY_LOCK_TTL_MS);
    if (!lockOutcome.available) {
      logger.incident("idempotency_degraded_mode", { stage: "acquire_lock" });
      const result = await execute();
      return { kind: "fresh", result, protectedByIdempotency: false };
    }
    if (lockOutcome.value) {
      const lateReplay = readReplay(await store.readResult(idempotencyKey), deserialize);
      if (lateReplay !== null) {
        await store.releaseLock(idempotencyKey, lockToken);
        return { kind: "replayed", result: lateReplay };
      }
      return runAsOwner(parameters, lockToken);
    }
    if (nowEpochMs() >= waitDeadline) {
      return { kind: "in_progress" };
    }
    await sleep(IDEMPOTENCY_POLL_INTERVAL_MS);
    const pollReplay = readReplay(await store.readResult(idempotencyKey), deserialize);
    if (pollReplay !== null) {
      return { kind: "replayed", result: pollReplay };
    }
  }
}

export function createRedisIdempotencyStore(logger: Logger): IdempotencyStore {
  return {
    readResult: (idempotencyKey) =>
      attemptRedisOperation(
        "idempotency_read",
        async (redis) => {
          const storedValue = await redis.get<string>(buildIdempotencyResultKey(idempotencyKey));
          return typeof storedValue === "string" ? storedValue : null;
        },
        logger,
      ),
    acquireLock: (idempotencyKey, lockToken, ttlMs) =>
      attemptRedisOperation(
        "idempotency_lock",
        async (redis) => {
          const reply = await redis.set(buildIdempotencyLockKey(idempotencyKey), lockToken, { nx: true, px: ttlMs });
          return reply === "OK";
        },
        logger,
      ),
    writeResult: (idempotencyKey, serializedResult, ttlSeconds) =>
      attemptRedisOperation(
        "idempotency_write",
        async (redis) => {
          await redis.set(buildIdempotencyResultKey(idempotencyKey), serializedResult, { ex: ttlSeconds });
          return true as const;
        },
        logger,
      ),
    releaseLock: (idempotencyKey, lockToken) =>
      attemptRedisOperation(
        "idempotency_release",
        async (redis) => {
          await redis.eval(RELEASE_LOCK_SCRIPT, [buildIdempotencyLockKey(idempotencyKey)], [lockToken]);
          return true as const;
        },
        logger,
      ),
  };
}
