import type { Logger } from "./logger";
import { attemptRedisOperation, type RedisOutcome } from "./redis";

export interface RateLimitPolicy {
  readonly name: string;
  readonly maxRequests: number;
  readonly windowMs: number;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly resetAtEpochMs: number;
  readonly retryAfterSeconds: number;
}

export interface RateLimiter {
  readonly consume: (subject: string, policy: RateLimitPolicy) => Promise<RedisOutcome<RateLimitDecision>>;
}

export const CHECKOUT_RATE_LIMIT_PER_IP: RateLimitPolicy = Object.freeze({
  name: "checkout_ip",
  maxRequests: 5,
  windowMs: 60_000,
});

export const CHECKOUT_RATE_LIMIT_GLOBAL: RateLimitPolicy = Object.freeze({
  name: "checkout_global",
  maxRequests: 6_000,
  windowMs: 60_000,
});

export const CHALLENGE_RATE_LIMIT_PER_IP: RateLimitPolicy = Object.freeze({
  name: "checkout_challenge_ip",
  maxRequests: 30,
  windowMs: 60_000,
});

export const ORDER_STATUS_RATE_LIMIT_PER_IP: RateLimitPolicy = Object.freeze({
  name: "order_status_ip",
  maxRequests: 120,
  windowMs: 60_000,
});

export const ORDER_STATUS_RATE_LIMIT_GLOBAL: RateLimitPolicy = Object.freeze({
  name: "order_status_global",
  maxRequests: 20_000,
  windowMs: 60_000,
});

export const SLIDING_WINDOW_CONSUME_SCRIPT = `
local key = KEYS[1]
local window_ms = tonumber(ARGV[1])
local max_requests = tonumber(ARGV[2])
local member = ARGV[3]
local redis_time = redis.call('TIME')
local now_ms = tonumber(redis_time[1]) * 1000 + math.floor(tonumber(redis_time[2]) / 1000)
redis.call('ZREMRANGEBYSCORE', key, '-inf', now_ms - window_ms)
local current_count = redis.call('ZCARD', key)
if current_count >= max_requests then
  local oldest_entry = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldest_score = tonumber(oldest_entry[2]) or now_ms
  return {0, current_count, oldest_score + window_ms, now_ms}
end
redis.call('ZADD', key, now_ms, member)
redis.call('PEXPIRE', key, window_ms)
local oldest_after_insert = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
local oldest_after_insert_score = tonumber(oldest_after_insert[2]) or now_ms
return {1, current_count + 1, oldest_after_insert_score + window_ms, now_ms}
`;

export function buildRateLimitKey(policy: RateLimitPolicy, subject: string): string {
  return `ratelimit:${policy.name}:${subject}`;
}

export function interpretSlidingWindowReply(reply: unknown, policy: RateLimitPolicy): RateLimitDecision {
  if (!Array.isArray(reply) || reply.length < 4) {
    throw new Error("balasan script rate limit tidak valid");
  }
  const [allowedFlag, countAfter, resetAtEpochMs, nowEpochMs] = reply.map((element) => Number(element));
  if (
    allowedFlag === undefined ||
    countAfter === undefined ||
    resetAtEpochMs === undefined ||
    nowEpochMs === undefined ||
    [allowedFlag, countAfter, resetAtEpochMs, nowEpochMs].some((element) => !Number.isFinite(element))
  ) {
    throw new Error("balasan script rate limit berisi angka tidak valid");
  }
  const allowed = allowedFlag === 1;
  return {
    allowed,
    limit: policy.maxRequests,
    remaining: Math.max(0, policy.maxRequests - countAfter),
    resetAtEpochMs,
    retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((resetAtEpochMs - nowEpochMs) / 1000)),
  };
}

export function createRedisRateLimiter(logger: Logger): RateLimiter {
  return {
    consume: (subject, policy) =>
      attemptRedisOperation(
        `rate_limit_${policy.name}`,
        async (redis) => {
          const reply = await redis.eval(
            SLIDING_WINDOW_CONSUME_SCRIPT,
            [buildRateLimitKey(policy, subject)],
            [String(policy.windowMs), String(policy.maxRequests), globalThis.crypto.randomUUID()],
          );
          return interpretSlidingWindowReply(reply, policy);
        },
        logger,
      ),
  };
}

export interface CombinedRateLimitResult {
  readonly blockingDecision: RateLimitDecision | null;
  readonly headerDecision: RateLimitDecision | null;
  readonly degraded: boolean;
}

export async function consumeRateLimits(
  rateLimiter: RateLimiter,
  checks: readonly { readonly subject: string; readonly policy: RateLimitPolicy }[],
): Promise<CombinedRateLimitResult> {
  const outcomes = await Promise.all(checks.map((check) => rateLimiter.consume(check.subject, check.policy)));
  const decisions = outcomes.flatMap((outcome) => (outcome.available ? [outcome.value] : []));
  const blockingDecision = decisions.find((decision) => !decision.allowed) ?? null;
  return {
    blockingDecision,
    headerDecision: decisions[0] ?? null,
    degraded: decisions.length !== outcomes.length,
  };
}

export function buildRateLimitHeaders(decision: RateLimitDecision | null): Record<string, string> {
  if (decision === null) {
    return {};
  }
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(decision.limit),
    "X-RateLimit-Remaining": String(decision.remaining),
    "X-RateLimit-Reset": String(Math.ceil(decision.resetAtEpochMs / 1000)),
  };
  if (!decision.allowed) {
    headers["Retry-After"] = String(decision.retryAfterSeconds);
  }
  return headers;
}
