import type { Rarity } from "./discount";
import type { OrderLineItem, PaymentMethod } from "./menu";
import type { Logger } from "./logger";
import { errorResponse, jsonResponse } from "./http";
import { attemptRedisOperation, type RedisOutcome } from "./redis";

export const JAKARTA_TIME_ZONE = "Asia/Jakarta";
export const QUEUE_LAST_RESET_DATE_KEY = "queue:last_reset_date";
export const QUEUE_RESET_STATE_WRITE_ATTEMPTS = 3;

export const ORDER_STATUSES = ["menunggu_bayar", "dikonfirmasi", "selesai", "dibatalkan", "direfund"] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface NewOrderRecord {
  readonly username: string;
  readonly menuItems: readonly OrderLineItem[];
  readonly totalBeforeDiscount: number;
  readonly rarity: Rarity;
  readonly discountPercent: number;
  readonly totalFinal: number;
  readonly paymentMethod: PaymentMethod;
  readonly bundleQty: number;
}

export interface PersistedOrder {
  readonly id: string;
  readonly queueCode: string;
  readonly rarity: number;
  readonly discountPercent: number;
  readonly totalFinal: number;
  readonly status: OrderStatus;
  readonly createdAt: string;
  readonly paymentMethod: PaymentMethod;
}

export interface QueueDatabase {
  readonly createOrderWithQueueNumber: (record: NewOrderRecord) => Promise<PersistedOrder>;
  readonly restartQueueSequence: () => Promise<void>;
}

export const DEFAULT_STORE_CLOSED_MESSAGE = "Maaf, event belum dimulai";

export class StoreClosedError extends Error {
  readonly closedMessage: string;

  constructor(closedMessage: string) {
    super("toko_tutup");
    this.name = "StoreClosedError";
    this.closedMessage = closedMessage.trim() === "" ? DEFAULT_STORE_CLOSED_MESSAGE : closedMessage.trim();
  }
}

export function detectStoreClosed(databaseMessage: string, databaseDetail: string): StoreClosedError | null {
  return databaseMessage.includes("toko_tutup") ? new StoreClosedError(databaseDetail) : null;
}

export const BUNDLE_COOLDOWN_SECONDS = 180;

export type BundleRejectionReason = "paket_habis" | "paket_sudah_dibeli";

export class BundleUnavailableError extends Error {
  readonly reason: BundleRejectionReason;
  readonly waitSeconds: number;

  constructor(reason: BundleRejectionReason, waitSeconds = 0) {
    super(reason);
    this.name = "BundleUnavailableError";
    this.reason = reason;
    this.waitSeconds = waitSeconds;
  }
}

export function parseBundleWaitSeconds(databaseDetail: string): number {
  const seconds = Number.parseInt(databaseDetail.trim(), 10);
  return Number.isInteger(seconds) && seconds > 0 ? Math.min(seconds, BUNDLE_COOLDOWN_SECONDS) : BUNDLE_COOLDOWN_SECONDS;
}

export function formatWaitDuration(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.ceil(totalSeconds));
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  if (minutes === 0) {
    return `${seconds} detik`;
  }
  return seconds === 0 ? `${minutes} menit` : `${minutes} menit ${seconds} detik`;
}

export const STOCK_CODES = ["paket_bara", "mie_bara", "es_teh", "milk_tea"] as const;
export type StockCode = (typeof STOCK_CODES)[number];

export const STOCK_LABELS: Readonly<Record<StockCode, string>> = Object.freeze({
  paket_bara: "Paket Bara",
  mie_bara: "Mie Bara",
  es_teh: "Es Teh",
  milk_tea: "Milk Tea",
});

function isStockCode(value: string): value is StockCode {
  return (STOCK_CODES as readonly string[]).includes(value);
}

export class StockUnavailableError extends Error {
  readonly codes: readonly StockCode[];

  constructor(codes: readonly StockCode[]) {
    super("stok_habis");
    this.name = "StockUnavailableError";
    this.codes = codes;
  }
}

export function detectStockRejection(databaseMessage: string, databaseDetail: string): readonly StockCode[] | null {
  if (!databaseMessage.includes("stok_habis")) {
    return null;
  }
  return databaseDetail
    .split(",")
    .map((code) => code.trim())
    .filter(isStockCode);
}

export function describeStockShortage(codes: readonly StockCode[]): string {
  const names = codes.map((code) => STOCK_LABELS[code]);
  if (names.length === 0) {
    return "Stok menu yang kamu pilih tidak cukup. Kurangi jumlahnya lalu coba lagi.";
  }
  return `Stok ${names.join(" dan ")} tidak cukup. Kurangi jumlahnya atau ganti menu lain.`;
}

export function detectBundleRejection(databaseMessage: string): BundleRejectionReason | null {
  if (databaseMessage.includes("paket_habis")) {
    return "paket_habis";
  }
  if (databaseMessage.includes("paket_sudah_dibeli")) {
    return "paket_sudah_dibeli";
  }
  return null;
}

export class QueueSequenceUnavailableError extends Error {
  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "QueueSequenceUnavailableError";
  }
}

const JAKARTA_DATE_FORMAT = new Intl.DateTimeFormat("en-CA", {
  timeZone: JAKARTA_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function formatJakartaDate(moment: Date): string {
  return JAKARTA_DATE_FORMAT.format(moment);
}

export function shouldResetQueue(lastResetDate: string | null, todayInJakarta: string): boolean {
  return lastResetDate !== todayInJakarta;
}

export interface QueueResetStateStore {
  readonly readLastResetDate: () => Promise<RedisOutcome<string | null>>;
  readonly writeLastResetDate: (dateInJakarta: string) => Promise<RedisOutcome<true>>;
}

const JAKARTA_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function createRedisQueueResetStateStore(logger: Logger): QueueResetStateStore {
  return {
    readLastResetDate: () =>
      attemptRedisOperation(
        "queue_reset_state_read",
        async (redis) => {
          const storedValue = await redis.get<string>(QUEUE_LAST_RESET_DATE_KEY);
          return typeof storedValue === "string" && JAKARTA_DATE_PATTERN.test(storedValue) ? storedValue : null;
        },
        logger,
      ),
    writeLastResetDate: (dateInJakarta) =>
      attemptRedisOperation(
        "queue_reset_state_write",
        async (redis) => {
          await redis.set(QUEUE_LAST_RESET_DATE_KEY, dateInJakarta);
          return true as const;
        },
        logger,
      ),
  };
}

export interface QueueResetDependencies {
  readonly verifySignature: (signature: string, rawBody: string) => Promise<boolean>;
  readonly stateStore: QueueResetStateStore;
  readonly queueDatabase: QueueDatabase;
  readonly now: () => Date;
  readonly logger: Logger;
}

async function persistResetDateWithRetry(
  stateStore: QueueResetStateStore,
  dateInJakarta: string,
): Promise<boolean> {
  for (let attempt = 1; attempt <= QUEUE_RESET_STATE_WRITE_ATTEMPTS; attempt += 1) {
    const writeOutcome = await stateStore.writeLastResetDate(dateInJakarta);
    if (writeOutcome.available) {
      return true;
    }
  }
  return false;
}

export async function handleResetQueueRequest(
  request: Request,
  requestId: string,
  dependencies: QueueResetDependencies,
): Promise<Response> {
  const { verifySignature, stateStore, queueDatabase, now, logger } = dependencies;
  const signature = request.headers.get("upstash-signature");
  const rawBody = await request.text();

  if (signature === null || signature.trim() === "" || signature.length > 4096) {
    logger.security("queue_reset_signature_missing", { request_id: requestId });
    return errorResponse(requestId, 401, "invalid_signature", "signature tidak valid");
  }

  let signatureValid = false;
  try {
    signatureValid = await verifySignature(signature, rawBody);
  } catch {
    signatureValid = false;
  }
  if (!signatureValid) {
    logger.security("queue_reset_signature_invalid", { request_id: requestId });
    return errorResponse(requestId, 401, "invalid_signature", "signature tidak valid");
  }

  const todayInJakarta = formatJakartaDate(now());
  const lastResetOutcome = await stateStore.readLastResetDate();
  if (!lastResetOutcome.available) {
    logger.incident("queue_reset_state_unavailable", { request_id: requestId, today: todayInJakarta });
    return errorResponse(
      requestId,
      503,
      "reset_state_unavailable",
      "Status reset antrian tidak bisa dibaca, QStash akan mencoba ulang",
    );
  }

  if (!shouldResetQueue(lastResetOutcome.value, todayInJakarta)) {
    logger.info("queue_reset_checked_without_reset", { request_id: requestId, today: todayInJakarta });
    return jsonResponse({ reset: false, date: todayInJakarta }, { status: 200, requestId });
  }

  try {
    await queueDatabase.restartQueueSequence();
  } catch (error) {
    logger.critical("queue_reset_database_failed", {
      request_id: requestId,
      today: todayInJakarta,
      reason: error instanceof Error ? error.message : "unknown_error",
    });
    return errorResponse(requestId, 503, "database_unavailable", "Database tidak bisa diakses");
  }

  const statePersisted = await persistResetDateWithRetry(stateStore, todayInJakarta);
  if (!statePersisted) {
    logger.incident("queue_reset_state_not_persisted", { request_id: requestId, today: todayInJakarta });
  }
  logger.business("queue_seq_reset", {
    request_id: requestId,
    today: todayInJakarta,
    previous_reset_date: lastResetOutcome.value,
  });
  return jsonResponse({ reset: true, date: todayInJakarta }, { status: 200, requestId });
}
