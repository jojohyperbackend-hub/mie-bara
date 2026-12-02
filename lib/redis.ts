import { Redis } from "@upstash/redis";
import { readRequiredEnv } from "./env";
import { describeError, type Logger } from "./logger";

export const REDIS_PRODUCTION_TIMEOUT_MS = 1000;
export const REDIS_DEVELOPMENT_TIMEOUT_MS = 5000;

export function resolveRedisTimeoutMs(nodeEnv: string | undefined): number {
  return nodeEnv === "development" ? REDIS_DEVELOPMENT_TIMEOUT_MS : REDIS_PRODUCTION_TIMEOUT_MS;
}

export const REDIS_OPERATION_TIMEOUT_MS = resolveRedisTimeoutMs(process.env.NODE_ENV);
export const REDIS_RETRY_BACKOFF_MS = 200;
export const REDIS_CIRCUIT_OPEN_DURATION_MS = 5000;

export type RedisOutcome<TValue> =
  | { readonly available: true; readonly value: TValue }
  | { readonly available: false };

let cachedRedisClient: Redis | null = null;
let circuitOpenUntilEpochMs = 0;

export function getRedisClient(): Redis {
  if (cachedRedisClient === null) {
    cachedRedisClient = new Redis({
      url: readRequiredEnv("UPSTASH_REDIS_REST_URL"),
      token: readRequiredEnv("UPSTASH_REDIS_REST_TOKEN"),
      automaticDeserialization: false,
      enableTelemetry: false,
      keepAlive: true,
      retry: { retries: 0 },
      signal: () => AbortSignal.timeout(REDIS_OPERATION_TIMEOUT_MS),
    });
  }
  return cachedRedisClient;
}

export function waitMilliseconds(durationMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, durationMs);
  });
}

export async function attemptRedisOperation<TValue>(
  operationName: string,
  operation: (redis: Redis) => Promise<TValue>,
  logger: Logger,
): Promise<RedisOutcome<TValue>> {
  if (Date.now() < circuitOpenUntilEpochMs) {
    return { available: false };
  }
  let lastFailureReason = "unknown_error";
  for (let attemptIndex = 0; attemptIndex < 2; attemptIndex += 1) {
    try {
      const value = await operation(getRedisClient());
      return { available: true, value };
    } catch (error) {
      lastFailureReason = describeError(error);
      if (attemptIndex === 0) {
        await waitMilliseconds(REDIS_RETRY_BACKOFF_MS);
      }
    }
  }
  circuitOpenUntilEpochMs = Date.now() + REDIS_CIRCUIT_OPEN_DURATION_MS;
  logger.incident("redis_unavailable_degraded_mode", {
    operation: operationName,
    reason: lastFailureReason,
    circuit_open_ms: REDIS_CIRCUIT_OPEN_DURATION_MS,
  });
  return { available: false };
}

export async function pingRedis(logger: Logger): Promise<boolean> {
  const outcome = await attemptRedisOperation("ping", (redis) => redis.ping(), logger);
  return outcome.available && outcome.value === "PONG";
}
