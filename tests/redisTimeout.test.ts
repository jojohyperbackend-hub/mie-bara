import { describe, expect, it } from "vitest";
import { REDIS_DEVELOPMENT_TIMEOUT_MS, REDIS_PRODUCTION_TIMEOUT_MS, resolveRedisTimeoutMs } from "../lib/redis";

describe("batas waktu Redis", () => {
  it("production tetap 1 detik, mode dev lokal 5 detik supaya compile ulang tidak dianggap Redis mati", () => {
    expect(resolveRedisTimeoutMs("production")).toBe(REDIS_PRODUCTION_TIMEOUT_MS);
    expect(resolveRedisTimeoutMs("test")).toBe(REDIS_PRODUCTION_TIMEOUT_MS);
    expect(resolveRedisTimeoutMs(undefined)).toBe(REDIS_PRODUCTION_TIMEOUT_MS);
    expect(resolveRedisTimeoutMs("development")).toBe(REDIS_DEVELOPMENT_TIMEOUT_MS);
    expect(REDIS_PRODUCTION_TIMEOUT_MS).toBe(1000);
    expect(REDIS_DEVELOPMENT_TIMEOUT_MS).toBe(5000);
  });
});
