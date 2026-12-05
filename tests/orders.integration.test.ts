import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseAllowedOriginPolicy } from "../lib/env";
import {
  buildIdempotencyLockKey,
  buildIdempotencyResultKey,
  createRedisIdempotencyStore,
  RELEASE_LOCK_SCRIPT,
  type IdempotencyStore,
} from "../lib/idempotency";
import type { Logger, LogFields } from "../lib/logger";
import { MENU_CATALOG_VERSION } from "../lib/menu";
import {
  buildOrderStatusCacheKey,
  createMenuPriceSource,
  createRedisMenuCacheStore,
  createRedisOrderStatusCacheStore,
  handleCreateOrder,
  handleGetBundleStatus,
  handleGetMyOrderStatus,
  handleGetOrderStatus,
  MENU_CACHE_KEY,
  MENU_PRICE_CACHE_TTL_SECONDS,
  PENDING_ORDER_COOKIE,
  serializeMenuCache,
  type CheckoutDependencies,
  type MenuCacheStore,
  type OrderStatusCacheStore,
} from "../lib/orders";
import {
  createRedisQueueResetStateStore,
  QUEUE_LAST_RESET_DATE_KEY,
  type OrderStatus,
  type QueueDatabase,
} from "../lib/queue";
import {
  CHECKOUT_RATE_LIMIT_PER_IP,
  createRedisRateLimiter,
  SLIDING_WINDOW_CONSUME_SCRIPT,
  type RateLimitDecision,
  type RateLimiter,
  type RateLimitPolicy,
} from "../lib/rateLimit";
import type { RedisOutcome } from "../lib/redis";
import type { OrderStatusReader } from "../lib/supabase";
import { countOrders, createMigratedDatabase, createPgliteMenuPriceReader, createPgliteOrderStatusReader, createPgliteQueueDatabase, createPgliteStoreStatusReader } from "./testDatabase";
import { createCheckoutProofVerifier, deriveProofSecret, issueChallenge, type ProofNonceStore, type ProofRejection } from "../lib/checkoutProof";
import { CHECKOUT_PROOF_HEADER, formatProofHeader } from "../lib/proofFormat";
import { findProofCounter } from "../lib/proofSolver";

interface FakeRedisEntry {
  readonly value: string;
  readonly expiresAtEpochMs: number | null;
}

interface FakeRedisSetOptions {
  readonly nx?: boolean;
  readonly px?: number;
  readonly ex?: number;
}

const fakeRedisState = vi.hoisted(() => ({
  entries: new Map<string, { readonly value: string; readonly expiresAtEpochMs: number | null }>(),
  sortedSets: new Map<string, { readonly member: string; readonly score: number }[]>(),
  failing: false,
}));

vi.mock("@upstash/redis", () => {
  const readLive = (key: string): FakeRedisEntry | null => {
    const entry = fakeRedisState.entries.get(key);
    if (entry === undefined) {
      return null;
    }
    if (entry.expiresAtEpochMs !== null && entry.expiresAtEpochMs <= Date.now()) {
      fakeRedisState.entries.delete(key);
      return null;
    }
    return entry;
  };
  const guard = (): void => {
    if (fakeRedisState.failing) {
      throw new Error("koneksi Redis ditolak");
    }
  };
  class FakeRedis {
    async ping(): Promise<string> {
      guard();
      return "PONG";
    }

    async get<TValue>(key: string): Promise<TValue | null> {
      guard();
      return (readLive(key)?.value ?? null) as TValue | null;
    }

    async set(key: string, value: string, options: FakeRedisSetOptions = {}): Promise<"OK" | null> {
      guard();
      if (options.nx === true && readLive(key) !== null) {
        return null;
      }
      const ttlMs = options.px ?? (options.ex === undefined ? null : options.ex * 1000);
      fakeRedisState.entries.set(key, { value, expiresAtEpochMs: ttlMs === null ? null : Date.now() + ttlMs });
      return "OK";
    }

    async eval(script: string, keys: string[], args: string[]): Promise<unknown> {
      guard();
      const [key] = keys;
      if (key === undefined) {
        throw new Error("script butuh key");
      }
      if (script.includes("redis.call('GET', KEYS[1]) == ARGV[1]")) {
        if (readLive(key)?.value === args[0]) {
          fakeRedisState.entries.delete(key);
          return 1;
        }
        return 0;
      }
      if (script.includes("ZREMRANGEBYSCORE")) {
        const windowMs = Number(args[0]);
        const maxRequests = Number(args[1]);
        const now = Date.now();
        const members = (fakeRedisState.sortedSets.get(key) ?? []).filter((entry) => entry.score > now - windowMs);
        if (members.length >= maxRequests) {
          fakeRedisState.sortedSets.set(key, members);
          return [0, members.length, (members[0]?.score ?? now) + windowMs, now];
        }
        const updated = [...members, { member: String(args[2]), score: now }];
        fakeRedisState.sortedSets.set(key, updated);
        return [1, updated.length, (updated[0]?.score ?? now) + windowMs, now];
      }
      throw new Error("script tidak dikenal");
    }
  }
  return { Redis: FakeRedis };
});

const ALLOWED_ORIGIN = "https://order.quickorder.app";
const UNAVAILABLE: { readonly available: false } = { available: false };

interface RecordedLogEntry {
  readonly level: string;
  readonly event: string;
  readonly fields: LogFields;
}

interface RecordingLogger extends Logger {
  readonly entries: RecordedLogEntry[];
}

function createRecordingLogger(): RecordingLogger {
  const entries: RecordedLogEntry[] = [];
  const record =
    (level: string) =>
    (event: string, fields: LogFields = {}): void => {
      entries.push({ level, event, fields });
    };
  return {
    entries,
    info: record("info"),
    warning: record("warning"),
    error: record("error"),
    critical: record("critical"),
    security: record("security"),
    business: record("business"),
    incident: record("incident"),
  };
}

class ManualClock {
  private currentEpochMs = Date.parse("2026-11-25T03:00:00.000Z");

  readonly now = (): number => this.currentEpochMs;

  advance(durationMs: number): void {
    this.currentEpochMs += durationMs;
  }
}

interface ToggleableAvailability {
  available: boolean;
}

function createInMemoryRateLimiter(clock: ManualClock): RateLimiter & ToggleableAvailability {
  const hitsByKey = new Map<string, number[]>();
  const limiter = {
    available: true,
    consume: async (subject: string, policy: RateLimitPolicy): Promise<RedisOutcome<RateLimitDecision>> => {
      if (!limiter.available) {
        return UNAVAILABLE;
      }
      const key = `${policy.name}:${subject}`;
      const now = clock.now();
      const activeHits = (hitsByKey.get(key) ?? []).filter((hitEpochMs) => hitEpochMs > now - policy.windowMs);
      if (activeHits.length >= policy.maxRequests) {
        const oldestHit = activeHits[0] ?? now;
        hitsByKey.set(key, activeHits);
        return {
          available: true,
          value: {
            allowed: false,
            limit: policy.maxRequests,
            remaining: 0,
            resetAtEpochMs: oldestHit + policy.windowMs,
            retryAfterSeconds: Math.max(1, Math.ceil((oldestHit + policy.windowMs - now) / 1000)),
          },
        };
      }
      const updatedHits = [...activeHits, now];
      hitsByKey.set(key, updatedHits);
      return {
        available: true,
        value: {
          allowed: true,
          limit: policy.maxRequests,
          remaining: policy.maxRequests - updatedHits.length,
          resetAtEpochMs: (updatedHits[0] ?? now) + policy.windowMs,
          retryAfterSeconds: 0,
        },
      };
    },
  };
  return limiter;
}

function createInMemoryIdempotencyStore(clock: () => number): IdempotencyStore & ToggleableAvailability {
  const values = new Map<string, { readonly value: string; readonly expiresAtEpochMs: number }>();
  const readLive = (key: string): string | null => {
    const entry = values.get(key);
    if (entry === undefined || entry.expiresAtEpochMs <= clock()) {
      values.delete(key);
      return null;
    }
    return entry.value;
  };
  const store = {
    available: true,
    readResult: async (idempotencyKey: string): Promise<RedisOutcome<string | null>> =>
      store.available ? { available: true, value: readLive(`result:${idempotencyKey}`) } : UNAVAILABLE,
    acquireLock: async (idempotencyKey: string, lockToken: string, ttlMs: number): Promise<RedisOutcome<boolean>> => {
      if (!store.available) {
        return UNAVAILABLE;
      }
      const lockKey = `lock:${idempotencyKey}`;
      if (readLive(lockKey) !== null) {
        return { available: true, value: false };
      }
      values.set(lockKey, { value: lockToken, expiresAtEpochMs: clock() + ttlMs });
      return { available: true, value: true };
    },
    writeResult: async (idempotencyKey: string, serializedResult: string, ttlSeconds: number): Promise<RedisOutcome<true>> => {
      if (!store.available) {
        return UNAVAILABLE;
      }
      values.set(`result:${idempotencyKey}`, { value: serializedResult, expiresAtEpochMs: clock() + ttlSeconds * 1000 });
      return { available: true, value: true };
    },
    releaseLock: async (idempotencyKey: string, lockToken: string): Promise<RedisOutcome<true>> => {
      if (!store.available) {
        return UNAVAILABLE;
      }
      const lockKey = `lock:${idempotencyKey}`;
      if (readLive(lockKey) === lockToken) {
        values.delete(lockKey);
      }
      return { available: true, value: true };
    },
  };
  return store;
}

function createInMemoryMenuCacheStore(): MenuCacheStore & ToggleableAvailability & { stored: string | null; writes: number } {
  const store = {
    available: true,
    stored: null as string | null,
    writes: 0,
    read: async (): Promise<RedisOutcome<string | null>> =>
      store.available ? { available: true, value: store.stored } : UNAVAILABLE,
    write: async (serializedMenu: string): Promise<RedisOutcome<true>> => {
      if (!store.available) {
        return UNAVAILABLE;
      }
      store.stored = serializedMenu;
      store.writes += 1;
      return { available: true, value: true };
    },
  };
  return store;
}

function createPgliteBundleStatusReader(database: PGlite) {
  return async (username: string | null) => {
    const result = await database.query<{ sisa: number; tunggu_detik: number }>(
      "select * from public.get_bundle_status_by_username($1)",
      [username],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error("status paket kosong");
    }
    return row;
  };
}

function randomUuidV4(): string {
  return globalThis.crypto.randomUUID();
}

interface CheckoutRequestOptions {
  readonly body?: unknown;
  readonly rawBody?: string;
  readonly idempotencyKey?: string | null;
  readonly ip?: string;
  readonly origin?: string | null;
  readonly contentType?: string;
  readonly cookie?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

const VALID_BODY = {
  username: "Dimas",
  menu_items: [
    { name: "Mie Bara", variant: null, qty: 2 },
    { name: "Es Teh", variant: null, qty: 1 },
  ], payment_method: "dana"
};

function buildCheckoutRequest(options: CheckoutRequestOptions = {}): Request {
  const headers = new Headers({ "Content-Type": options.contentType ?? "application/json" });
  const idempotencyKey = options.idempotencyKey === undefined ? randomUuidV4() : options.idempotencyKey;
  if (idempotencyKey !== null) {
    headers.set("Idempotency-Key", idempotencyKey);
  }
  const origin = options.origin === undefined ? ALLOWED_ORIGIN : options.origin;
  if (origin !== null) {
    headers.set("Origin", origin);
  }
  headers.set("X-Forwarded-For", options.ip ?? "203.0.113.10");
  if (options.cookie !== undefined) {
    headers.set("Cookie", options.cookie);
  }
  Object.entries(options.headers ?? {}).forEach(([headerName, headerValue]) => {
    headers.set(headerName, headerValue);
  });
  return new Request(`${ALLOWED_ORIGIN}/api/orders`, {
    method: "POST",
    headers,
    body: options.rawBody ?? JSON.stringify(options.body ?? VALID_BODY),
  });
}

function createInMemoryProofNonceStore(): ProofNonceStore {
  const owners = new Map<string, string>();
  return {
    claim: async (nonce, owner) => {
      const existingOwner = owners.get(nonce);
      if (existingOwner === undefined) {
        owners.set(nonce, owner);
        return { available: true, value: "baru" };
      }
      return { available: true, value: existingOwner === owner ? "sama" : "lain" };
    },
  };
}

function delay(durationMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, durationMs);
  });
}

describe("POST /api/orders", () => {
  let database: PGlite;
  let clock: ManualClock;
  let logger: RecordingLogger;
  let rateLimiter: ReturnType<typeof createInMemoryRateLimiter>;
  let idempotencyStore: ReturnType<typeof createInMemoryIdempotencyStore>;
  let menuCacheStore: ReturnType<typeof createInMemoryMenuCacheStore>;
  let queueDatabase: QueueDatabase;
  let rollValue: number;

  const buildDependencies = (overrides: Partial<CheckoutDependencies> = {}): CheckoutDependencies => ({
    allowedOriginPolicy: parseAllowedOriginPolicy(ALLOWED_ORIGIN),
    rateLimiter,
    idempotencyStore,
    checkoutProof: { verify: async () => ({ ok: true }) },
    menuPriceSource: createMenuPriceSource(menuCacheStore, createPgliteMenuPriceReader(database), logger),
    queueDatabase,
    statusReader: createPgliteOrderStatusReader(database),
    storeStatusReader: createPgliteStoreStatusReader(database),
    randomIntBelow: () => rollValue,
    logger,
    sleep: async () => {
      clock.advance(150);
    },
    nowEpochMs: clock.now,
    ...overrides,
  });

  const checkout = (options: CheckoutRequestOptions = {}, overrides: Partial<CheckoutDependencies> = {}) =>
    handleCreateOrder(buildCheckoutRequest(options), "req-test-0001", buildDependencies(overrides));

  beforeEach(async () => {
    database = await createMigratedDatabase();
    clock = new ManualClock();
    logger = createRecordingLogger();
    rateLimiter = createInMemoryRateLimiter(clock);
    idempotencyStore = createInMemoryIdempotencyStore(clock.now);
    menuCacheStore = createInMemoryMenuCacheStore();
    queueDatabase = createPgliteQueueDatabase(database);
    rollValue = 30;
  });

  afterEach(async () => {
    await database.close();
  });

  it("T11: body valid dengan Idempotency-Key baru menghasilkan 200 dan order menunggu_bayar", async () => {
    const response = await checkout();
    expect(response.status).toBe(200);
    const payload = (await response.json()) as Record<string, unknown>;
    expect(payload).toMatchObject({
      queue_code: "1",
      rarity: 10,
      discount_percent: 15,
      total_before_discount: 24_000,
      total_final: 20_400,
      payment_method: "dana",
      bundle_qty: 0,
      status: "menunggu_bayar",
      qr_image_url: "/qr-dana.png",
    });
    const stored = await database.query<{ status: string; total_final: number }>(
      "select status, total_final from public.miebaraclient where id = $1",
      [payload.id],
    );
    expect(stored.rows[0]).toEqual({ status: "menunggu_bayar", total_final: 20_400 });
  });

  it("T12: menu tidak dikenal ditolak 400 dan menyebut item bermasalah", async () => {
    const response = await checkout({
      body: { username: "Dimas", menu_items: [{ name: "Mie Ayam", variant: null, qty: 1 }], payment_method: "dana" },
    });
    expect(response.status).toBe(400);
    const payload = (await response.json()) as { error: { message: string; fields: Record<string, string[]> } };
    expect(payload.error.message).toContain("Mie Ayam");
    expect(payload.error.fields["menu_items.0.name"]?.[0]).toContain("menu tidak dikenal");
    expect(await countOrders(database)).toBe(0);
  });

  it("T13: qty 0 ditolak 400", async () => {
    const response = await checkout({ body: { username: "Dimas", menu_items: [{ name: "Mie Bara", variant: null, qty: 0 }], payment_method: "dana" } });
    expect(response.status).toBe(400);
  });

  it("T14: qty 25 ditolak 400", async () => {
    const response = await checkout({ body: { username: "Dimas", menu_items: [{ name: "Mie Bara", variant: null, qty: 25 }], payment_method: "dana" } });
    expect(response.status).toBe(400);
  });

  it("T15: request tanpa Idempotency-Key ditolak 400", async () => {
    const response = await checkout({ idempotencyKey: null });
    expect(response.status).toBe(400);
    const invalidKeyResponse = await checkout({ idempotencyKey: "bukan-uuid" });
    expect(invalidKeyResponse.status).toBe(400);
  });

  it("T16: menu_items kosong ditolak 400", async () => {
    const response = await checkout({ body: { username: "Dimas", menu_items: [], payment_method: "dana" } });
    expect(response.status).toBe(400);
  });

  it("T17: field rarity dari client diabaikan, rarity tetap hasil reroll server", async () => {
    rollValue = 0;
    const response = await checkout({ body: { ...VALID_BODY, rarity: 15, total_final: 1 } });
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { rarity: number; total_final: number };
    expect(payload.rarity).toBe(0);
    expect(payload.total_final).toBe(12_000);
    expect(logger.entries.some((entry) => entry.event === "checkout_server_controlled_fields_ignored")).toBe(true);
  });

  it("T18 dan T34: request ke-6 dari IP yang sama dalam 1 menit ditolak 429 dengan Retry-After", async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await checkout({ ip: "198.51.100.7" });
      expect(response.status).toBe(200);
    }
    const sixthResponse = await checkout({ ip: "198.51.100.7" });
    expect(sixthResponse.status).toBe(429);
    expect(Number(sixthResponse.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(sixthResponse.headers.get("X-RateLimit-Remaining")).toBe("0");
    const otherIpResponse = await checkout({ ip: "198.51.100.8" });
    expect(otherIpResponse.status).toBe(200);
  });

  it("T35: setelah window 1 menit lewat, request diterima lagi", async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await checkout({ ip: "198.51.100.9" });
    }
    expect((await checkout({ ip: "198.51.100.9" })).status).toBe(429);
    clock.advance(60_001);
    expect((await checkout({ ip: "198.51.100.9" })).status).toBe(200);
  });

  it("T19: request kedua dengan key sama dalam 60 detik mengembalikan response identik tanpa order kedua", async () => {
    const idempotencyKey = randomUuidV4();
    const firstResponse = await checkout({ idempotencyKey });
    rollValue = 99;
    clock.advance(30_000);
    const secondResponse = await checkout({ idempotencyKey });
    expect(firstResponse.status).toBe(200);
    expect(secondResponse.status).toBe(200);
    expect(await secondResponse.json()).toEqual(await firstResponse.json());
    expect(secondResponse.headers.get("Idempotent-Replayed")).toBe("true");
    expect(await countOrders(database)).toBe(1);
  });

  it("T20: dua request key sama nyaris bersamaan hanya insert sekali dan menerima hasil yang sama", async () => {
    const slowQueueDatabase: QueueDatabase = {
      createOrderWithQueueNumber: async (record) => {
        await delay(250);
        return queueDatabase.createOrderWithQueueNumber(record);
      },
      restartQueueSequence: queueDatabase.restartQueueSequence,
    };
    const realTimeStore = createInMemoryIdempotencyStore(Date.now);
    const overrides: Partial<CheckoutDependencies> = {
      queueDatabase: slowQueueDatabase,
      idempotencyStore: realTimeStore,
      sleep: delay,
      nowEpochMs: Date.now,
    };
    const idempotencyKey = randomUuidV4();
    const [firstResponse, secondResponse] = await Promise.all([
      checkout({ idempotencyKey, ip: "192.0.2.1" }, overrides),
      checkout({ idempotencyKey, ip: "192.0.2.2" }, overrides),
    ]);
    expect(firstResponse.status).toBe(200);
    expect(secondResponse.status).toBe(200);
    expect(await secondResponse.json()).toEqual(await firstResponse.json());
    expect(await countOrders(database)).toBe(1);
  });

  it("T20b: request kedua yang menunggu lock melewati batas waktu mendapat 409 sedang diproses", async () => {
    const neverFinishingRelease = createInMemoryIdempotencyStore(clock.now);
    const idempotencyKey = randomUuidV4();
    await neverFinishingRelease.acquireLock(idempotencyKey, "lock-pemilik-lain", 10_000);
    const response = await checkout({ idempotencyKey }, { idempotencyStore: neverFinishingRelease });
    expect(response.status).toBe(409);
    expect(await countOrders(database)).toBe(0);
  });

  it("T21: key yang sama setelah 61 detik dianggap request baru", async () => {
    const idempotencyKey = randomUuidV4();
    const firstResponse = await checkout({ idempotencyKey });
    clock.advance(61_000);
    const secondResponse = await checkout({ idempotencyKey });
    const firstPayload = (await firstResponse.json()) as { id: string };
    const secondPayload = (await secondResponse.json()) as { id: string };
    expect(secondPayload.id).not.toBe(firstPayload.id);
    expect(await countOrders(database)).toBe(2);
  });

  it("pelanggan tidak bisa pesan lagi sebelum pesanan sebelumnya divalidasi kasir", async () => {
    const firstResponse = await checkout({ ip: "198.51.100.40" });
    expect(firstResponse.status).toBe(200);
    const setCookie = firstResponse.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${PENDING_ORDER_COOKIE}=`);
    expect(setCookie).toContain("HttpOnly");
    const firstPayload = (await firstResponse.json()) as { id: string; queue_code: string };
    const cookie = `${PENDING_ORDER_COOKIE}=${firstPayload.id}`;

    const blockedResponse = await checkout({ ip: "198.51.100.40", cookie });
    expect(blockedResponse.status).toBe(409);
    const blockedPayload = (await blockedResponse.json()) as { error: { code: string; message: string } };
    expect(blockedPayload.error.code).toBe("pending_order");
    expect(blockedPayload.error.message).toContain(`#${firstPayload.queue_code}`);
    expect(await countOrders(database)).toBe(1);

    await database.query("update public.miebaraclient set status = 'dikonfirmasi' where id = $1", [firstPayload.id]);
    const allowedResponse = await checkout({ ip: "198.51.100.40", cookie });
    expect(allowedResponse.status).toBe(200);
    expect(await countOrders(database)).toBe(2);
  });

  it("pesanan sebelumnya yang dibatalkan kasir atau cookie rusak tidak memblokir pesanan baru", async () => {
    const firstPayload = (await (await checkout()).json()) as { id: string };
    await database.query(
      "update public.miebaraclient set status = 'dibatalkan', closed_at = now(), close_reason = 'tidak jadi' where id = $1",
      [firstPayload.id],
    );
    expect((await checkout({ cookie: `${PENDING_ORDER_COOKIE}=${firstPayload.id}` })).status).toBe(200);
    expect((await checkout({ cookie: `${PENDING_ORDER_COOKIE}=bukan-uuid` })).status).toBe(200);
  });

  it("replay idempotency dengan cookie pesanan yang sama tetap mengembalikan hasil yang sama", async () => {
    const idempotencyKey = randomUuidV4();
    const firstResponse = await checkout({ idempotencyKey });
    const firstPayload = (await firstResponse.json()) as { id: string };
    const replayResponse = await checkout({ idempotencyKey, cookie: `${PENDING_ORDER_COOKIE}=${firstPayload.id}` });
    expect(replayResponse.status).toBe(200);
    expect(((await replayResponse.json()) as { id: string }).id).toBe(firstPayload.id);
  });

  it("paket saja tidak ikut potongan acak, bayar tunai tersimpan, dan stok berkurang", async () => {
    rollValue = 0;
    const response = await checkout({
      body: { username: "Sari", menu_items: [{ name: "Paket Bara", variant: null, qty: 1 }], payment_method: "tunai" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      total_before_discount: 28_000,
      total_final: 28_000,
      discount_percent: 0,
      payment_method: "tunai",
      bundle_qty: 1,
    });
    const stock = await database.query<{ jumlah: number }>("select jumlah from public.quickorder_stok where kode = 'paket_bara'");
    expect(stock.rows[0]?.jumlah).toBe(9);
    const stored = await database.query<{ payment_method: string }>("select payment_method from public.miebaraclient");
    expect(stored.rows[0]?.payment_method).toBe("tunai");
  });

  it("paket + menu biasa: potongan acak hanya dari menu biasa", async () => {
    rollValue = 0;
    const response = await checkout({
      body: {
        username: "Budi",
        menu_items: [
          { name: "Paket Bara", variant: null, qty: 1 },
          { name: "Milk Tea", variant: null, qty: 1 },
        ],
        payment_method: "dana",
      },
    });
    expect(await response.json()).toMatchObject({ total_before_discount: 35_000, total_final: 30_100, discount_percent: 70 });
  });

  it("paket lebih dari 1 per pesanan ditolak 400", async () => {
    const response = await checkout({
      body: { username: "Budi", menu_items: [{ name: "Paket Bara", variant: null, qty: 2 }], payment_method: "dana" },
    });
    expect(response.status).toBe(400);
  });

  it("paket dibatasi per username: nama sama ditolak 3 menit, nama beda tetap bisa, dan setelah 3 menit bisa beli lagi", async () => {
    const bundleBody = (username: string) => ({
      username,
      menu_items: [{ name: "Paket Bara", variant: null, qty: 1 }],
      payment_method: "dana",
    });
    const first = await checkout({ body: bundleBody("Rara") });
    expect(first.status).toBe(200);
    const firstPayload = (await first.json()) as { id: string };
    const sameName = await checkout({ body: bundleBody("  rara ") });
    expect(sameName.status).toBe(409);
    const sameNamePayload = (await sameName.json()) as { error: { code: string; message: string } };
    expect(sameNamePayload.error.code).toBe("paket_sudah_dibeli");
    expect(sameNamePayload.error.message).toMatch(/Bisa beli lagi dalam (2 menit|3 menit)/);
    const otherName = await checkout({ body: bundleBody("Bimo") });
    expect(otherName.status).toBe(200);
    await database.query("update public.miebaraclient set created_at = now() - interval '181 seconds' where id = $1", [
      firstPayload.id,
    ]);
    const afterCooldown = await checkout({ body: bundleBody("Rara") });
    expect(afterCooldown.status).toBe(200);
  });

  it("paket yang dibatalkan kasir tidak menghitung jeda 3 menit", async () => {
    const bundleBody = { username: "Lina", menu_items: [{ name: "Paket Bara", variant: null, qty: 1 }], payment_method: "dana" };
    const first = await checkout({ body: bundleBody });
    const firstPayload = (await first.json()) as { id: string };
    await database.query("update public.miebaraclient set status = 'dibatalkan', closed_at = now() where id = $1", [firstPayload.id]);
    expect((await checkout({ body: bundleBody })).status).toBe(200);
  });

  it("status paket per username: sisa stok dan sisa jeda detik", async () => {
    const reader = createPgliteBundleStatusReader(database);
    expect((await reader("Tono")).tunggu_detik).toBe(0);
    await checkout({ body: { username: "Tono", menu_items: [{ name: "Paket Bara", variant: null, qty: 1 }], payment_method: "dana" } });
    const afterPurchase = await reader("tono");
    expect(afterPurchase.sisa).toBe(9);
    expect(afterPurchase.tunggu_detik).toBeGreaterThan(170);
    expect(afterPurchase.tunggu_detik).toBeLessThanOrEqual(180);
    expect((await reader(null)).tunggu_detik).toBe(0);
  });

  it("stok paket habis ditolak 409 paket_habis dan stok kembali saat pesanan paket dihapus kasir", async () => {
    await database.query("update public.quickorder_stok set jumlah = 1 where kode = 'paket_bara'");
    const bundleBody = { username: "Ani", menu_items: [{ name: "Paket Bara", variant: null, qty: 1 }], payment_method: "dana" };
    const first = await checkout({ body: bundleBody });
    expect(first.status).toBe(200);
    const blocked = await checkout({ body: { ...bundleBody, username: "Ani Dua" } });
    expect(blocked.status).toBe(409);
    expect(((await blocked.json()) as { error: { code: string } }).error.code).toBe("paket_habis");
    const firstPayload = (await first.json()) as { id: string };
    await database.query(
      "update public.miebaraclient set status = 'dibatalkan', closed_at = now() where id = $1",
      [firstPayload.id],
    );
    const stock = await database.query<{ jumlah: number }>("select jumlah from public.quickorder_stok where kode = 'paket_bara'");
    expect(stock.rows[0]?.jumlah).toBe(1);
    const log = await database.query<{ aksi: string }>("select aksi from public.kasir_log order by id");
    expect(log.rows.map((row) => row.aksi)).toEqual(["pesanan_masuk"]);
  });

  it("stok tiap menu berkurang otomatis, paket ikut mengurangi Mie Bara dan Es Teh", async () => {
    const response = await checkout({
      body: {
        username: "Dita",
        menu_items: [
          { name: "Paket Bara", variant: null, qty: 1 },
          { name: "Mie Bara", variant: null, qty: 2 },
          { name: "Milk Tea", variant: null, qty: 3 },
        ],
        payment_method: "tunai",
      },
    });
    expect(response.status).toBe(200);
    const stock = await database.query<{ kode: string; jumlah: number }>("select kode, jumlah from public.quickorder_stok order by kode");
    expect(Object.fromEntries(stock.rows.map((row) => [row.kode, row.jumlah]))).toEqual({
      es_teh: 49,
      mie_bara: 47,
      milk_tea: 47,
      paket_bara: 9,
    });
    const stored = await database.query<{ stok_dipakai: Record<string, number> }>("select stok_dipakai from public.miebaraclient");
    expect(stored.rows[0]?.stok_dipakai).toEqual({ es_teh: 1, mie_bara: 3, milk_tea: 3, paket_bara: 1 });
  });

  it("stok menu tidak cukup ditolak 409 stok_habis tanpa memakai nomor antrian, dan dihapus kasir mengembalikan semua stok", async () => {
    await database.query("update public.quickorder_stok set jumlah = 1 where kode = 'mie_bara'");
    const blocked = await checkout({
      body: { username: "Eko", menu_items: [{ name: "Mie Bara", variant: null, qty: 2 }], payment_method: "dana" },
    });
    expect(blocked.status).toBe(409);
    const blockedPayload = (await blocked.json()) as { error: { code: string; message: string } };
    expect(blockedPayload.error.code).toBe("stok_habis");
    expect(blockedPayload.error.message).toContain("Mie Bara");
    const bundleBlocked = await checkout({
      body: {
        username: "Eko",
        menu_items: [
          { name: "Paket Bara", variant: null, qty: 1 },
          { name: "Mie Bara", variant: null, qty: 1 },
        ],
        payment_method: "dana",
      },
    });
    expect(bundleBlocked.status).toBe(409);
    const accepted = await checkout({
      body: {
        username: "Eko",
        menu_items: [
          { name: "Mie Bara", variant: null, qty: 1 },
          { name: "Es Teh", variant: null, qty: 2 },
        ],
        payment_method: "dana",
      },
    });
    expect(accepted.status).toBe(200);
    const acceptedPayload = (await accepted.json()) as { id: string; queue_code: string };
    expect(acceptedPayload.queue_code).toBe("1");
    await database.query("update public.miebaraclient set status = 'dibatalkan', closed_at = now() where id = $1", [acceptedPayload.id]);
    const stock = await database.query<{ kode: string; jumlah: number }>(
      "select kode, jumlah from public.quickorder_stok where kode in ('mie_bara', 'es_teh') order by kode",
    );
    expect(stock.rows).toEqual([
      { kode: "es_teh", jumlah: 50 },
      { kode: "mie_bara", jumlah: 1 },
    ]);
  });

  it("stok bisa diatur, ditambah, dan dikurangi manual lewat change_menu_stock dan tercatat di log", async () => {
    await database.query("select * from public.change_menu_stock('milk_tea', 'atur', 20, null)");
    await database.query("select * from public.change_menu_stock('milk_tea', 'tambah', 5, null)");
    const reduced = await database.query<{ jumlah: number }>("select jumlah from public.change_menu_stock('milk_tea', 'kurang', 3, null)");
    expect(reduced.rows[0]?.jumlah).toBe(22);
    await expect(database.query("select * from public.change_menu_stock('milk_tea', 'kurang', 999, null)")).rejects.toThrow(
      /stok_tidak_valid/,
    );
    await expect(database.query("select * from public.change_menu_stock('nasi', 'atur', 1, null)")).rejects.toThrow(
      /stok_tidak_ditemukan/,
    );
    const log = await database.query<{ detail: { cara: string; sesudah: number } }>(
      "select detail from public.kasir_log where aksi = 'stok_menu_diubah' order by id",
    );
    expect(log.rows.map((row) => [row.detail.cara, row.detail.sesudah])).toEqual([
      ["atur", 20],
      ["tambah", 25],
      ["kurang", 22],
    ]);
    const availability = await database.query<{ nama_menu: string; sisa: number }>("select * from public.get_menu_availability()");
    expect(Object.fromEntries(availability.rows.map((row) => [row.nama_menu, row.sisa]))).toEqual({
      "Es Teh": 50,
      "Mie Bara": 50,
      "Milk Tea": 22,
      "Paket Bara": 10,
    });
  });

  it("menolak metode bayar selain dana atau tunai", async () => {
    expect((await checkout({ body: { ...VALID_BODY, payment_method: "kartu" } })).status).toBe(400);
    expect((await checkout({ body: { username: "X", menu_items: VALID_BODY.menu_items } })).status).toBe(400);
  });

  it("checkout ditolak kalau bukti anti-spam tidak valid, kedaluwarsa, atau sudah dipakai, dan tidak ada pesanan dibuat", async () => {
    const rejections: ProofRejection[] = ["bukti_tidak_valid", "bukti_kedaluwarsa", "bukti_terpakai"];
    for (const reason of rejections) {
      const response = await checkout({}, { checkoutProof: { verify: async () => ({ ok: false, reason }) } });
      expect(response.status).toBe(reason === "bukti_terpakai" ? 409 : 400);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(reason);
    }
    expect(await countOrders(database)).toBe(0);
    expect(logger.entries.map((entry) => entry.event)).toContain("checkout_proof_rejected");
  });

  it("checkout memakai bukti asli dari endpoint tantangan sampai pesanan masuk", async () => {
    const secret = deriveProofSecret("kunci-service-role-uji");
    const nonceStore = createInMemoryProofNonceStore();
    const verifier = createCheckoutProofVerifier({
      secret,
      nonceStore,
      nowEpochSeconds: () => Math.floor(clock.now() / 1000),
      minimumDifficultyBits: 8,
      logger,
    });
    const issued = issueChallenge(secret, Math.floor(clock.now() / 1000), 8);
    const counter = findProofCounter(issued.challenge, issued.difficultyBits, 0, 1_000_000);
    expect(counter).not.toBeNull();
    const response = await checkout(
      { headers: { [CHECKOUT_PROOF_HEADER]: formatProofHeader(issued.challenge, issued.signature, counter ?? 0) } },
      { checkoutProof: verifier },
    );
    expect(response.status).toBe(200);
    expect(await countOrders(database)).toBe(1);
  });

  it("menolak origin di luar whitelist dengan 403", async () => {
    expect((await checkout({ origin: "https://penipu.example" })).status).toBe(403);
    expect((await checkout({ origin: null })).status).toBe(403);
  });

  it("menolak Content-Type selain application/json dengan 415", async () => {
    expect((await checkout({ contentType: "text/plain" })).status).toBe(415);
  });

  it("menolak JSON rusak, body kosong, body terlalu besar, dan field tak dikenal", async () => {
    expect((await checkout({ rawBody: "{username:" })).status).toBe(400);
    expect((await checkout({ rawBody: "" })).status).toBe(400);
    expect((await checkout({ rawBody: JSON.stringify({ ...VALID_BODY, catatan: "x".repeat(11_000) }) })).status).toBe(413);
    expect((await checkout({ body: { ...VALID_BODY, catatan: "pedas level 5" } })).status).toBe(400);
  });

  it("menolak qty desimal, qty string, varian salah, username kosong, dan nama dengan karakter kontrol", async () => {
    const invalidBodies = [
      { username: "Dimas", menu_items: [{ name: "Mie Bara", variant: null, qty: 1.5 }], payment_method: "dana" },
      { username: "Dimas", menu_items: [{ name: "Mie Bara", variant: null, qty: "2" }], payment_method: "dana" },
      { username: "Dimas", menu_items: [{ name: "Es Teh", variant: "Jumbo", qty: 1 }], payment_method: "dana" },
      { username: "   ", menu_items: [{ name: "Mie Bara", variant: null, qty: 1 }], payment_method: "dana" },
      { username: "Dim\u0000as", menu_items: [{ name: "Mie Bara", variant: null, qty: 1 }], payment_method: "dana" },
      { username: "x".repeat(31), menu_items: [{ name: "Mie Bara", variant: null, qty: 1 }], payment_method: "dana" },
    ];
    for (const body of invalidBodies) {
      const response = await checkout({ body });
      expect(response.status).toBe(400);
    }
    expect(await countOrders(database)).toBe(0);
  });

  it("menggabungkan item duplikat dan menolak kalau qty gabungan melebihi 20", async () => {
    const mergedResponse = await checkout({
      body: {
        username: "  Sari  ",
        menu_items: [
          { name: "Milk Tea", variant: null, qty: 1 },
          { name: "Milk Tea", variant: null, qty: 2 },
        ], payment_method: "dana"
      },
    });
    expect(mergedResponse.status).toBe(200);
    const stored = await database.query<{ username: string; menu_items: unknown }>(
      "select username, menu_items from public.miebaraclient",
    );
    expect(stored.rows[0]?.username).toBe("Sari");
    expect(stored.rows[0]?.menu_items).toEqual([{ name: "Milk Tea", variant: null, qty: 3 }]);
    const overflowResponse = await checkout({
      body: {
        username: "Sari",
        menu_items: [
          { name: "Milk Tea", variant: null, qty: 15 },
          { name: "Milk Tea", variant: null, qty: 10 },
        ], payment_method: "dana"
      },
    });
    expect(overflowResponse.status).toBe(400);
  });

  it("database gagal menghasilkan 503 tanpa partial success", async () => {
    const failingDatabase: QueueDatabase = {
      createOrderWithQueueNumber: async () => {
        const { QueueSequenceUnavailableError } = await import("../lib/queue");
        throw new QueueSequenceUnavailableError("koneksi terputus");
      },
      restartQueueSequence: async () => undefined,
    };
    const response = await checkout({}, { queueDatabase: failingDatabase });
    expect(response.status).toBe(503);
    const payload = (await response.json()) as { error: { message: string } };
    expect(payload.error.message).not.toContain("koneksi terputus");
  });

  it("T37: cache menu kosong membaca harga dari database lalu cache diisi ulang", async () => {
    expect(menuCacheStore.stored).toBeNull();
    const response = await checkout();
    expect(response.status).toBe(200);
    expect(menuCacheStore.writes).toBe(1);
    const cached = JSON.parse(menuCacheStore.stored ?? "{}") as { version: string; items: { key: string; unit_price: number }[] };
    expect(cached.version).toBe(MENU_CATALOG_VERSION);
    expect(cached.items).toContainEqual({ key: "Paket Bara|", unit_price: 28_000 });
    expect(MENU_CACHE_KEY).toBe("menu:list");
  });

  it("cache menu yang tidak lengkap diabaikan dan diganti harga dari database", async () => {
    menuCacheStore.stored = JSON.stringify({
      version: MENU_CATALOG_VERSION,
      items: [{ key: "Mie Bara|", unit_price: 1 }],
    });
    const response = await checkout();
    const payload = (await response.json()) as { total_before_discount: number };
    expect(payload.total_before_discount).toBe(24_000);
    const cached = JSON.parse(menuCacheStore.stored ?? "{}") as { items: { key: string; unit_price: number }[] };
    expect(cached.items).toContainEqual({ key: "Mie Bara|", unit_price: 10_000 });
  });

  it("harga yang diubah kasir dipakai checkout setelah cache habis, dan tercatat di log", async () => {
    await database.query("select * from public.set_menu_price('Mie Bara', 15000, null)");
    const response = await checkout();
    expect(((await response.json()) as { total_before_discount: number }).total_before_discount).toBe(34_000);
    await expect(database.query("select * from public.set_menu_price('Mie Bara', 15050, null)")).rejects.toThrow(/harga_tidak_valid/);
    await expect(database.query("select * from public.set_menu_price('Mie Bara', 100, null)")).rejects.toThrow(/harga_tidak_valid/);
    await expect(database.query("select * from public.set_menu_price('Nasi', 5000, null)")).rejects.toThrow(/menu_tidak_ditemukan/);
    await database.query("select * from public.set_menu_price('Mie Bara', 15000, null)");
    const log = await database.query<{ detail: { nama: string; harga_lama: number; harga_baru: number } }>(
      "select detail from public.kasir_log where aksi = 'harga_menu_diubah'",
    );
    expect(log.rows.map((row) => row.detail)).toEqual([{ nama: "Mie Bara", harga_lama: 10_000, harga_baru: 15_000 }]);
  });

  it("cache harga dipakai selama masih berlaku walau database berubah", async () => {
    await checkout();
    await database.query("select * from public.set_menu_price('Mie Bara', 20000, null)");
    const response = await checkout();
    expect(((await response.json()) as { total_before_discount: number }).total_before_discount).toBe(24_000);
  });

  it("GET /api/menu/paket mengirim harga menu terbaru dari database untuk halaman pelanggan", async () => {
    await database.query("select * from public.set_menu_price('Es Teh', 5000, null)");
    const response = await handleGetBundleStatus(new Request(`${ALLOWED_ORIGIN}/api/menu/paket?username=Sari`), "req-paket-0001", {
      bundleStatusReader: {
        readBundleStatus: async () => ({ remaining: 10, waitSeconds: 0, menuStock: { "Mie Bara": 50 } }),
      },
      menuPriceSource: createMenuPriceSource(createInMemoryMenuCacheStore(), createPgliteMenuPriceReader(database), logger),
      storeStatusReader: createPgliteStoreStatusReader(database),
      rateLimiter,
      logger,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      harga: 28_000,
      harga_menu: { "Paket Bara": 28_000, "Mie Bara": 10_000, "Es Teh": 5_000, "Milk Tea": 7_000 },
      sisa: 10,
      toko: { buka: true, pesan: "Maaf, event belum dimulai" },
    });
  });

  it("toko ditutup kasir: checkout ditolak 409 dengan pesan kustom dan tidak ada pesanan atau stok terpakai", async () => {
    await database.query("select * from public.set_store_status(false, 'Event mulai jam 4 sore ya!', null)");
    const response = await checkout();
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { code: string; message: string } }).error).toEqual({
      code: "toko_tutup",
      message: "Event mulai jam 4 sore ya!",
    });
    expect(await countOrders(database)).toBe(0);
    const stock = await database.query<{ jumlah: number }>("select jumlah from public.quickorder_stok where kode = 'mie_bara'");
    expect(stock.rows[0]?.jumlah).toBe(50);
    await database.query("select * from public.set_store_status(true, null, null)");
    expect((await checkout()).status).toBe(200);
    const log = await database.query<{ aksi: string; detail: { pesan: string } }>(
      "select aksi, detail from public.kasir_log where kategori = 'sistem' order by id",
    );
    expect(log.rows.map((row) => [row.aksi, row.detail.pesan])).toEqual([
      ["toko_ditutup", "Event mulai jam 4 sore ya!"],
      ["toko_dibuka", "Event mulai jam 4 sore ya!"],
    ]);
  });

  it("toko tertutup tetap ditolak database walau pengecekan status di server gagal dibaca", async () => {
    await database.query("select * from public.set_store_status(false, null, null)");
    const response = await checkout(
      {},
      {
        storeStatusReader: {
          readStoreStatus: async () => {
            throw new Error("database lambat");
          },
        },
      },
    );
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { message: string } }).error.message).toBe("Maaf, event belum dimulai");
    expect(logger.entries.map((entry) => entry.event)).toContain("store_status_read_failed");
  });

  it("status toko: pesan kosong memakai pesan sebelumnya, pesan terlalu panjang ditolak", async () => {
    await database.query("select * from public.set_store_status(false, '   ', null)");
    const status = await database.query<{ buka: boolean; pesan_tutup: string }>("select * from public.get_store_status()");
    expect(status.rows[0]).toEqual({ buka: false, pesan_tutup: "Maaf, event belum dimulai" });
    await expect(database.query("select * from public.set_store_status(false, $1, null)", ["x".repeat(121)])).rejects.toThrow(
      /status_toko_tidak_valid/,
    );
    await expect(database.query("select * from public.set_store_status(null, 'a', null)")).rejects.toThrow(/status_toko_tidak_valid/);
  });

  it("checkout 503 kalau harga menu belum diatur di database", async () => {
    await database.query("delete from public.quickorder_menu_harga where nama_menu = 'Milk Tea'");
    const response = await checkout();
    expect(response.status).toBe(503);
  });

  it("T39: Redis down total, checkout tetap berhasil dan insiden tercatat", async () => {
    rateLimiter.available = false;
    idempotencyStore.available = false;
    menuCacheStore.available = false;
    const response = await checkout();
    expect(response.status).toBe(200);
    expect(logger.entries.some((entry) => entry.level === "incident" && entry.event === "idempotency_degraded_mode")).toBe(
      true,
    );
    expect(await countOrders(database)).toBe(1);
  });
});

describe("GET /api/orders/:id/status", () => {
  let database: PGlite;
  let clock: ManualClock;
  let logger: RecordingLogger;
  let databaseReads: number;
  let statusReader: OrderStatusReader;
  let statusCache: OrderStatusCacheStore;

  beforeEach(async () => {
    database = await createMigratedDatabase();
    clock = new ManualClock();
    logger = createRecordingLogger();
    databaseReads = 0;
    statusReader = createPgliteOrderStatusReader(database, () => {
      databaseReads += 1;
    });
    const cached = new Map<string, { readonly value: string; readonly expiresAtEpochMs: number }>();
    statusCache = {
      read: async (orderId) => {
        const entry = cached.get(orderId);
        return { available: true, value: entry !== undefined && entry.expiresAtEpochMs > clock.now() ? entry.value : null };
      },
      write: async (orderId, serializedStatus, ttlSeconds) => {
        cached.set(orderId, { value: serializedStatus, expiresAtEpochMs: clock.now() + ttlSeconds * 1000 });
        return { available: true, value: true };
      },
    };
  });

  afterEach(async () => {
    await database.close();
  });

  const requestStatus = (orderId: string) =>
    handleGetOrderStatus(new Request(`${ALLOWED_ORIGIN}/api/orders/${orderId}/status`), "req-status-0001", orderId, {
      statusReader,
      statusCache,
      rateLimiter: createInMemoryRateLimiter(clock),
      logger,
    });

  it("T38: status yang masih di cache 3 detik hanya query database sekali", async () => {
    const order = await createPgliteQueueDatabase(database).createOrderWithQueueNumber({
      username: "Sari",
      menuItems: [{ name: "Milk Tea", variant: null, qty: 2 }],
      totalBeforeDiscount: 14_000,
      rarity: 15,
      discountPercent: 0.1,
      totalFinal: 13_986,
      paymentMethod: "dana",
      bundleQty: 0,
    });
    const responses = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      responses.push(await requestStatus(order.id));
      clock.advance(500);
    }
    expect(responses.every((response) => response.status === 200)).toBe(true);
    expect(databaseReads).toBe(1);
    expect(await responses[0]?.json()).toEqual({
      id: order.id,
      status: "menunggu_bayar",
      queue_code: "1",
      antrian_di_depan: 0,
    });
    clock.advance(3_000);
    await requestStatus(order.id);
    expect(databaseReads).toBe(2);
  });

  it("id bukan UUID ditolak 400 dan order tidak ada menghasilkan 404", async () => {
    expect((await requestStatus("bukan-uuid")).status).toBe(400);
    expect((await requestStatus(randomUuidV4())).status).toBe(404);
  });

  const placeOrder = (username: string) =>
    createPgliteQueueDatabase(database).createOrderWithQueueNumber({
      username,
      menuItems: [{ name: "Milk Tea", variant: null, qty: 1 }],
      totalBeforeDiscount: 7_000,
      rarity: 0,
      discountPercent: 0,
      totalFinal: 7_000,
      paymentMethod: "tunai",
      bundleQty: 0,
    });

  const readStatusPayload = async (orderId: string) => {
    clock.advance(4_000);
    return (await (await requestStatus(orderId)).json()) as { status: string; antrian_di_depan: number };
  };

  it("posisi antrian menghitung pesanan aktif di depan, maju saat yang depan selesai atau dihapus", async () => {
    const first = await placeOrder("A");
    const second = await placeOrder("B");
    const third = await placeOrder("C");
    expect((await readStatusPayload(third.id)).antrian_di_depan).toBe(2);
    await database.query("update public.miebaraclient set status = 'dikonfirmasi' where id = $1", [first.id]);
    expect((await readStatusPayload(third.id)).antrian_di_depan).toBe(2);
    await database.query("update public.miebaraclient set status = 'selesai' where id = $1", [first.id]);
    expect((await readStatusPayload(third.id)).antrian_di_depan).toBe(1);
    await database.query("update public.miebaraclient set status = 'dibatalkan', closed_at = now() where id = $1", [second.id]);
    expect((await readStatusPayload(third.id)).antrian_di_depan).toBe(0);
    expect(await readStatusPayload(first.id)).toMatchObject({ status: "selesai", antrian_di_depan: 0 });
  });

  it("GET /api/orders/saya membaca pesanan dari cookie perangkat, tanpa cookie 404", async () => {
    const order = await placeOrder("Sari");
    const dependencies = { statusReader, statusCache, rateLimiter: createInMemoryRateLimiter(clock), logger };
    const withoutCookie = await handleGetMyOrderStatus(new Request(`${ALLOWED_ORIGIN}/api/orders/saya`), "req-saya-0001", dependencies);
    expect(withoutCookie.status).toBe(404);
    expect(((await withoutCookie.json()) as { error: { code: string } }).error.code).toBe("no_active_order");
    const withCookie = await handleGetMyOrderStatus(
      new Request(`${ALLOWED_ORIGIN}/api/orders/saya`, { headers: { Cookie: `${PENDING_ORDER_COOKIE}=${order.id}` } }),
      "req-saya-0002",
      dependencies,
    );
    expect(await withCookie.json()).toEqual({ id: order.id, status: "menunggu_bayar", queue_code: "1", antrian_di_depan: 0 });
  });

  it("kasir bisa memindah urutan pesanan dan posisi pelanggan ikut berubah", async () => {
    const first = await placeOrder("A");
    const second = await placeOrder("B");
    const third = await placeOrder("C");
    const moved = await database.query<{ queue_code: string; posisi: number; jumlah_aktif: number }>(
      "select * from public.update_order_queue($1, null, 1, null)",
      [third.id],
    );
    expect(moved.rows[0]).toEqual({ queue_code: "3", posisi: 1, jumlah_aktif: 3 });
    expect((await readStatusPayload(third.id)).antrian_di_depan).toBe(0);
    expect((await readStatusPayload(first.id)).antrian_di_depan).toBe(1);
    expect((await readStatusPayload(second.id)).antrian_di_depan).toBe(2);
    const toLast = await database.query<{ posisi: number }>("select * from public.update_order_queue($1, null, 99, null)", [third.id]);
    expect(toLast.rows[0]?.posisi).toBe(3);
    expect((await readStatusPayload(first.id)).antrian_di_depan).toBe(0);
    const newcomer = await placeOrder("D");
    expect((await readStatusPayload(newcomer.id)).antrian_di_depan).toBe(3);
    const log = await database.query<{ detail: { urutan_lama: number; urutan_baru: number } }>(
      "select detail from public.kasir_log where aksi = 'urutan_antrian_diubah' order by id",
    );
    expect(log.rows.map((row) => [row.detail.urutan_lama, row.detail.urutan_baru])).toEqual([
      [3, 1],
      [1, 3],
    ]);
  });

  it("kasir bisa mengganti nomor antrian pesanan, nomor yang sudah dipakai hari ini ditolak", async () => {
    const first = await placeOrder("A");
    await placeOrder("B");
    const changed = await database.query<{ queue_code: string; posisi: number }>(
      "select * from public.update_order_queue($1, 77, null, null)",
      [first.id],
    );
    expect(changed.rows[0]).toMatchObject({ queue_code: "77", posisi: 1 });
    expect(await readStatusPayload(first.id)).toMatchObject({ queue_code: "77" });
    await expect(database.query("select * from public.update_order_queue($1, 2, null, null)", [first.id])).rejects.toThrow(
      /antrian_dipakai/,
    );
    await expect(database.query("select * from public.update_order_queue($1, null, null, null)", [first.id])).rejects.toThrow(
      /antrian_tidak_valid/,
    );
    await expect(database.query("select * from public.update_order_queue($1, 0, null, null)", [first.id])).rejects.toThrow(
      /antrian_tidak_valid/,
    );
    await expect(
      database.query("select * from public.update_order_queue($1, 5, null, null)", ["99999999-9999-4999-8999-999999999999"]),
    ).rejects.toThrow(/pesanan_tidak_ditemukan/);
    await database.query("update public.miebaraclient set status = 'selesai' where id = $1", [first.id]);
    await expect(database.query("select * from public.update_order_queue($1, 5, null, null)", [first.id])).rejects.toThrow(
      /pesanan_tidak_aktif/,
    );
    const log = await database.query<{ detail: { nomor_lama: string; nomor_baru: string } }>(
      "select detail from public.kasir_log where aksi = 'nomor_antrian_diubah'",
    );
    expect(log.rows.map((row) => [row.detail.nomor_lama, row.detail.nomor_baru])).toEqual([["1", "77"]]);
  });

  it("nomor antrian berikutnya bisa diatur dan nomor yang sudah dipakai hari ini dilewati", async () => {
    await placeOrder("A");
    await placeOrder("B");
    const next = await database.query<{ get_next_queue_number: string }>("select public.get_next_queue_number()");
    expect(Number(next.rows[0]?.get_next_queue_number)).toBe(3);
    await database.query("select public.set_next_queue_number(50, null)");
    expect((await placeOrder("C")).queueCode).toBe("50");
    await database.query("select public.set_next_queue_number(2, null)");
    expect((await placeOrder("D")).queueCode).toBe("3");
    await expect(database.query("select public.set_next_queue_number(0, null)")).rejects.toThrow(/antrian_tidak_valid/);
    await expect(database.query("select public.set_next_queue_number(10000, null)")).rejects.toThrow(/antrian_tidak_valid/);
    const log = await database.query<{ detail: { sebelum: number; sesudah: number } }>(
      "select detail from public.kasir_log where aksi = 'antrian_diatur' order by id",
    );
    expect(log.rows.map((row) => [Number(row.detail.sebelum), Number(row.detail.sesudah)])).toEqual([
      [3, 50],
      [51, 2],
    ]);
  });
});

describe("adapter Redis (Upstash) untuk cache, lock, dan rate limit", () => {
  const logger = createRecordingLogger();

  beforeEach(() => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://redis-uji.upstash.io");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "token-uji");
    fakeRedisState.entries.clear();
    fakeRedisState.sortedSets.clear();
    fakeRedisState.failing = false;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("idempotency store menyimpan hasil, mengunci dengan NX, dan hanya melepas lock miliknya", async () => {
    const store = createRedisIdempotencyStore(logger);
    const idempotencyKey = randomUuidV4();
    expect(await store.readResult(idempotencyKey)).toEqual({ available: true, value: null });
    expect(await store.acquireLock(idempotencyKey, "pemilik-a", 10_000)).toEqual({ available: true, value: true });
    expect(await store.acquireLock(idempotencyKey, "pemilik-b", 10_000)).toEqual({ available: true, value: false });
    await store.releaseLock(idempotencyKey, "pemilik-b");
    expect(fakeRedisState.entries.get(buildIdempotencyLockKey(idempotencyKey))?.value).toBe("pemilik-a");
    await store.releaseLock(idempotencyKey, "pemilik-a");
    expect(fakeRedisState.entries.has(buildIdempotencyLockKey(idempotencyKey))).toBe(false);
    await store.writeResult(idempotencyKey, "{\"ok\":true}", 60);
    expect(await store.readResult(idempotencyKey)).toEqual({ available: true, value: "{\"ok\":true}" });
    const storedEntry = fakeRedisState.entries.get(buildIdempotencyResultKey(idempotencyKey));
    expect((storedEntry?.expiresAtEpochMs ?? 0) - Date.now()).toBeGreaterThan(59_000);
    expect(RELEASE_LOCK_SCRIPT).toContain("DEL");
  });

  it("menu cache, status cache, dan state reset antrian membaca dan menulis key yang benar", async () => {
    const menuStore = createRedisMenuCacheStore(logger);
    expect(await menuStore.read()).toEqual({ available: true, value: null });
    const serializedMenu = serializeMenuCache(new Map([["Mie Bara|", 10_000]]));
    await menuStore.write(serializedMenu);
    const storedMenu = fakeRedisState.entries.get(MENU_CACHE_KEY);
    expect((storedMenu?.expiresAtEpochMs ?? 0) - Date.now()).toBeGreaterThan((MENU_PRICE_CACHE_TTL_SECONDS - 1) * 1000);
    expect(await menuStore.read()).toEqual({ available: true, value: serializedMenu });

    const statusStore = createRedisOrderStatusCacheStore(logger);
    const orderId = randomUuidV4();
    await statusStore.write(orderId, "{}", 3);
    expect(fakeRedisState.entries.has(buildOrderStatusCacheKey(orderId))).toBe(true);
    expect(await statusStore.read(orderId)).toEqual({ available: true, value: "{}" });

    const resetStore = createRedisQueueResetStateStore(logger);
    expect(await resetStore.readLastResetDate()).toEqual({ available: true, value: null });
    await resetStore.writeLastResetDate("2026-11-25");
    expect(fakeRedisState.entries.get(QUEUE_LAST_RESET_DATE_KEY)?.value).toBe("2026-11-25");
    expect(await resetStore.readLastResetDate()).toEqual({ available: true, value: "2026-11-25" });
  });

  it("rate limiter sliding window menolak request ke-6 dan memberi retry-after", async () => {
    const limiter = createRedisRateLimiter(logger);
    const decisions = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      decisions.push(await limiter.consume("203.0.113.99", CHECKOUT_RATE_LIMIT_PER_IP));
    }
    const lastDecision = decisions[5];
    expect(decisions.slice(0, 5).every((decision) => decision.available && decision.value.allowed)).toBe(true);
    expect(lastDecision?.available).toBe(true);
    if (lastDecision?.available === true) {
      expect(lastDecision.value.allowed).toBe(false);
      expect(lastDecision.value.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    }
    expect(SLIDING_WINDOW_CONSUME_SCRIPT).toContain("ZREMRANGEBYSCORE");
  });

  it("Redis gagal total masuk degraded mode dan mencatat insiden", async () => {
    fakeRedisState.failing = true;
    const recordingLogger = createRecordingLogger();
    const store = createRedisIdempotencyStore(recordingLogger);
    expect(await store.readResult(randomUuidV4())).toEqual({ available: false });
    expect(recordingLogger.entries.some((entry) => entry.event === "redis_unavailable_degraded_mode")).toBe(true);
  });
});
