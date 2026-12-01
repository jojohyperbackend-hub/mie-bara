import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Logger, LogFields } from "../lib/logger";
import {
  handleResetQueueRequest,
  type QueueDatabase,
  type QueueResetDependencies,
  type QueueResetStateStore,
} from "../lib/queue";
import type { RedisOutcome } from "../lib/redis";
import { createMigratedDatabase, createPgliteQueueDatabase, moveAllOrdersToYesterday } from "./testDatabase";

const VALID_SIGNATURE = "tanda-tangan-qstash-valid";
const RESET_URL = "https://order.quickorder.app/api/internal/reset-queue";
const FIXED_NOW = new Date("2026-11-25T01:00:00.000Z");

interface RecordedEvent {
  readonly event: string;
  readonly fields: LogFields;
}

function createRecordingLogger(): Logger & { readonly events: RecordedEvent[] } {
  const events: RecordedEvent[] = [];
  const record = (event: string, fields: LogFields = {}): void => {
    events.push({ event, fields });
  };
  return {
    events,
    info: record,
    warning: record,
    error: record,
    critical: record,
    security: record,
    business: record,
    incident: record,
  };
}

function createStateStore(initialDate: string | null): QueueResetStateStore & {
  storedDate: string | null;
  available: boolean;
} {
  const store = {
    storedDate: initialDate,
    available: true,
    readLastResetDate: async (): Promise<RedisOutcome<string | null>> =>
      store.available ? { available: true, value: store.storedDate } : { available: false },
    writeLastResetDate: async (dateInJakarta: string): Promise<RedisOutcome<true>> => {
      if (!store.available) {
        return { available: false };
      }
      store.storedDate = dateInJakarta;
      return { available: true, value: true };
    },
  };
  return store;
}

function buildResetRequest(signature: string | null): Request {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (signature !== null) {
    headers.set("Upstash-Signature", signature);
  }
  return new Request(RESET_URL, { method: "POST", headers, body: "{}" });
}

describe("POST /api/internal/reset-queue", () => {
  let database: PGlite;
  let queueDatabase: QueueDatabase;
  let logger: ReturnType<typeof createRecordingLogger>;

  const buildDependencies = (stateStore: QueueResetStateStore): QueueResetDependencies => ({
    verifySignature: async (signature) => signature === VALID_SIGNATURE,
    stateStore,
    queueDatabase,
    now: () => FIXED_NOW,
    logger,
  });

  const createOrder = () =>
    queueDatabase.createOrderWithQueueNumber({
      username: "Dimas",
      menuItems: [{ name: "Mie Bara", variant: null, qty: 1 }],
      totalBeforeDiscount: 7_000,
      rarity: 15,
      discountPercent: 0.1,
      totalFinal: 6_993,
    paymentMethod: "dana",
    bundleQty: 0,
    });

  beforeEach(async () => {
    database = await createMigratedDatabase();
    queueDatabase = createPgliteQueueDatabase(database);
    logger = createRecordingLogger();
  });

  afterEach(async () => {
    await database.close();
  });

  it("T40: last_reset_date sama dengan hari ini tidak mereset queue_seq", async () => {
    await createOrder();
    await createOrder();
    const stateStore = createStateStore("2026-11-25");
    const response = await handleResetQueueRequest(buildResetRequest(VALID_SIGNATURE), "req-reset-0001", buildDependencies(stateStore));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ reset: false, date: "2026-11-25" });
    expect((await createOrder()).queueCode).toBe("3");
  });

  it("T41: last_reset_date kemarin mereset queue_seq ke 1 dan menyimpan tanggal hari ini", async () => {
    await createOrder();
    await createOrder();
    await moveAllOrdersToYesterday(database);
    const stateStore = createStateStore("2026-11-24");
    const response = await handleResetQueueRequest(buildResetRequest(VALID_SIGNATURE), "req-reset-0002", buildDependencies(stateStore));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ reset: true, date: "2026-11-25" });
    expect(stateStore.storedDate).toBe("2026-11-25");
    expect((await createOrder()).queueCode).toBe("1");
    expect(logger.events.some((entry) => entry.event === "queue_seq_reset")).toBe(true);
  });

  it("T41b: dipanggil berulang kali di hari yang sama hanya mereset sekali", async () => {
    const stateStore = createStateStore(null);
    const dependencies = buildDependencies(stateStore);
    const firstResponse = await handleResetQueueRequest(buildResetRequest(VALID_SIGNATURE), "req-reset-0003", dependencies);
    await createOrder();
    const secondResponse = await handleResetQueueRequest(buildResetRequest(VALID_SIGNATURE), "req-reset-0004", dependencies);
    expect(await firstResponse.json()).toMatchObject({ reset: true });
    expect(await secondResponse.json()).toMatchObject({ reset: false });
    expect((await createOrder()).queueCode).toBe("2");
  });

  it("T42: request tanpa signature valid ditolak 401 dan queue_seq tidak berubah", async () => {
    await createOrder();
    const stateStore = createStateStore("2026-11-24");
    const missingSignature = await handleResetQueueRequest(buildResetRequest(null), "req-reset-0005", buildDependencies(stateStore));
    const wrongSignature = await handleResetQueueRequest(
      buildResetRequest("tanda-tangan-palsu"),
      "req-reset-0006",
      buildDependencies(stateStore),
    );
    const throwingVerifier = await handleResetQueueRequest(buildResetRequest("apa-saja"), "req-reset-0007", {
      ...buildDependencies(stateStore),
      verifySignature: async () => {
        throw new Error("signature rusak");
      },
    });
    expect(missingSignature.status).toBe(401);
    expect(wrongSignature.status).toBe(401);
    expect(throwingVerifier.status).toBe(401);
    expect(stateStore.storedDate).toBe("2026-11-24");
    expect((await createOrder()).queueCode).toBe("2");
  });

  it("status reset tidak bisa dibaca (Redis down) menghasilkan 503 tanpa mereset", async () => {
    await createOrder();
    const stateStore = createStateStore("2026-11-24");
    stateStore.available = false;
    const response = await handleResetQueueRequest(buildResetRequest(VALID_SIGNATURE), "req-reset-0008", buildDependencies(stateStore));
    expect(response.status).toBe(503);
    expect((await createOrder()).queueCode).toBe("2");
  });

  it("database gagal saat reset menghasilkan 503 dan tanggal reset tidak disimpan", async () => {
    const stateStore = createStateStore("2026-11-24");
    const response = await handleResetQueueRequest(buildResetRequest(VALID_SIGNATURE), "req-reset-0009", {
      ...buildDependencies(stateStore),
      queueDatabase: {
        createOrderWithQueueNumber: queueDatabase.createOrderWithQueueNumber,
        restartQueueSequence: async () => {
          throw new Error("database mati");
        },
      },
    });
    expect(response.status).toBe(503);
    expect(stateStore.storedDate).toBe("2026-11-24");
  });
});
