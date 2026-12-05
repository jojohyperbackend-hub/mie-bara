import { z } from "zod";
import {
  calculateDiscount,
  DiscountCalculationError,
  RarityRollError,
  reroll,
  type RandomIntBelow,
  type Rarity,
} from "./discount";
import type { AllowedOriginPolicy } from "./env";
import {
  errorResponse,
  isRequestOriginAllowed,
  jsonResponse,
  readJsonBody,
  resolveClientIp,
  UUID_PATTERN,
  zodIssuesToFieldErrors,
  type FieldErrors,
} from "./http";
import type { CheckoutProofVerifier, ProofRejection } from "./checkoutProof";
import { executeIdempotently, isValidIdempotencyKey, type IdempotencyStore } from "./idempotency";
import { describeError, type Logger } from "./logger";
import {
  buildMenuItemKey,
  describeMenuItem,
  findMenuItem,
  MAX_DISTINCT_LINE_ITEMS,
  MAX_ORDER_TOTAL_RUPIAH,
  MAX_QTY_PER_ITEM,
  MAX_TOTAL_QTY_PER_ORDER,
  MAX_BUNDLE_PER_CUSTOMER,
  MENU_CATALOG_VERSION,
  MENU_ITEMS,
  MIN_QTY_PER_ITEM,
  validateUsername,
  type OrderLineItem,
  type PaymentMethod,
} from "./menu";
import { CHECKOUT_PROOF_HEADER } from "./proofFormat";
import {
  BUNDLE_COOLDOWN_SECONDS,
  BundleUnavailableError,
  formatWaitDuration,
  describeStockShortage,
  StockUnavailableError,
  StoreClosedError,
  ORDER_STATUSES,
  QueueSequenceUnavailableError,
  type OrderStatus,
  type QueueDatabase,
} from "./queue";
import {
  buildRateLimitHeaders,
  CHECKOUT_RATE_LIMIT_GLOBAL,
  CHECKOUT_RATE_LIMIT_PER_IP,
  consumeRateLimits,
  ORDER_STATUS_RATE_LIMIT_GLOBAL,
  ORDER_STATUS_RATE_LIMIT_PER_IP,
  type RateLimiter,
} from "./rateLimit";
import { attemptRedisOperation, type RedisOutcome } from "./redis";
import {
  DatabaseUnavailableError,
  type BundleStatusReader,
  type OrderStatusReader,
  type OrderStatusSnapshot,
  type StoreStatus,
  type StoreStatusReader,
} from "./supabase";

export const QR_IMAGE_URL = "/qr-dana.png";
export const MENU_CACHE_KEY = "menu:list";
export const ORDER_STATUS_CACHE_TTL_SECONDS = 3;
export const PENDING_ORDER_COOKIE = "__Host-qo_pesanan_aktif";
export const PENDING_ORDER_COOKIE_TTL_SECONDS = 12 * 60 * 60;

export const SERVER_CONTROLLED_FIELDS: readonly string[] = Object.freeze([
  "id",
  "queue_code",
  "rarity",
  "discount_percent",
  "total_before_discount",
  "total_final",
  "status",
  "created_at",
  "confirmed_by",
]);

const CHECKOUT_LINE_ITEM_SCHEMA = z.strictObject({
  name: z.string({ error: "nama menu wajib berupa teks" }).min(1, "nama menu wajib diisi").max(40, "nama menu terlalu panjang"),
  variant: z
    .string({ error: "varian wajib berupa teks atau null" })
    .min(1, "varian tidak boleh kosong")
    .max(20, "varian terlalu panjang")
    .nullable(),
  qty: z
    .number({ error: "qty wajib berupa angka" })
    .int("qty wajib bilangan bulat")
    .min(MIN_QTY_PER_ITEM, "qty tidak valid")
    .max(MAX_QTY_PER_ITEM, "qty tidak valid"),
});

const CHECKOUT_REQUEST_SCHEMA = z.strictObject({
  username: z.string({ error: "username wajib berupa teks" }).max(200, "username terlalu panjang"),
  menu_items: z
    .array(CHECKOUT_LINE_ITEM_SCHEMA, { error: "menu_items wajib berupa array" })
    .min(1, "pesanan tidak boleh kosong")
    .max(MAX_DISTINCT_LINE_ITEMS, `maksimal ${MAX_DISTINCT_LINE_ITEMS} jenis menu per pesanan`),
  payment_method: z.enum(["dana", "tunai"], { error: "metode bayar wajib dana atau tunai" }),
});

export const CHECKOUT_RESULT_SCHEMA = z.strictObject({
  id: z.uuid(),
  queue_code: z.string().min(1),
  rarity: z.number().int(),
  discount_percent: z.number(),
  total_before_discount: z.number().int().positive(),
  total_final: z.number().int().nonnegative(),
  status: z.literal("menunggu_bayar"),
  qr_image_url: z.literal(QR_IMAGE_URL),
  payment_method: z.enum(["dana", "tunai"]),
  bundle_qty: z.number().int().min(0).max(MAX_BUNDLE_PER_CUSTOMER),
});

export type CheckoutResult = z.infer<typeof CHECKOUT_RESULT_SCHEMA>;

export interface ValidatedCheckout {
  readonly username: string;
  readonly lineItems: readonly OrderLineItem[];
  readonly paymentMethod: PaymentMethod;
}

export type CheckoutValidation =
  | { readonly valid: true; readonly checkout: ValidatedCheckout; readonly strippedFields: readonly string[] }
  | { readonly valid: false; readonly message: string; readonly fields: FieldErrors };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripServerControlledFields(payload: unknown): {
  readonly sanitizedPayload: unknown;
  readonly strippedFields: readonly string[];
} {
  if (!isPlainObject(payload)) {
    return { sanitizedPayload: payload, strippedFields: [] };
  }
  const strippedFields = Object.keys(payload).filter((fieldName) => SERVER_CONTROLLED_FIELDS.includes(fieldName));
  const sanitizedPayload = Object.fromEntries(
    Object.entries(payload).filter(([fieldName]) => !SERVER_CONTROLLED_FIELDS.includes(fieldName)),
  );
  return { sanitizedPayload, strippedFields };
}

function mergeDuplicateLineItems(lineItems: readonly OrderLineItem[]): readonly OrderLineItem[] {
  const mergedByKey = lineItems.reduce<Map<string, OrderLineItem>>((merged, lineItem) => {
    const key = buildMenuItemKey(lineItem.name, lineItem.variant);
    const existing = merged.get(key);
    const nextLineItem =
      existing === undefined ? lineItem : { name: lineItem.name, variant: lineItem.variant, qty: existing.qty + lineItem.qty };
    return new Map(merged).set(key, nextLineItem);
  }, new Map());
  return Array.from(mergedByKey.values());
}

function collectFirstMessage(fields: FieldErrors): string {
  const firstMessages = Object.values(fields)[0];
  return firstMessages?.[0] ?? "input tidak valid";
}

export function validateCheckoutPayload(payload: unknown): CheckoutValidation {
  const { sanitizedPayload, strippedFields } = stripServerControlledFields(payload);
  const parsed = CHECKOUT_REQUEST_SCHEMA.safeParse(sanitizedPayload);
  if (!parsed.success) {
    const fields = zodIssuesToFieldErrors(parsed.error.issues);
    return { valid: false, message: collectFirstMessage(fields), fields };
  }

  const fieldErrors: Record<string, string[]> = {};
  const appendFieldError = (fieldPath: string, message: string): void => {
    fieldErrors[fieldPath] = [...(fieldErrors[fieldPath] ?? []), message];
  };

  const usernameValidation = validateUsername(parsed.data.username);
  if (!usernameValidation.valid) {
    appendFieldError("username", usernameValidation.message);
  }

  parsed.data.menu_items.forEach((lineItem, index) => {
    const menuItem = findMenuItem(lineItem.name, lineItem.variant);
    if (menuItem !== undefined) {
      return;
    }
    const nameExists = MENU_ITEMS.some((candidate) => candidate.name === lineItem.name);
    if (nameExists) {
      appendFieldError(`menu_items.${index}.variant`, `varian tidak valid untuk ${lineItem.name}`);
      return;
    }
    appendFieldError(`menu_items.${index}.name`, `menu tidak dikenal: ${lineItem.name}`);
  });

  const mergedLineItems = mergeDuplicateLineItems(parsed.data.menu_items);
  mergedLineItems.forEach((lineItem) => {
    if (lineItem.qty > MAX_QTY_PER_ITEM) {
      appendFieldError("menu_items", `qty gabungan ${describeMenuItem(lineItem)} melebihi ${MAX_QTY_PER_ITEM}`);
    }
  });
  const bundleQty = mergedLineItems
    .filter((lineItem) => findMenuItem(lineItem.name, lineItem.variant)?.kind === "paket")
    .reduce((sum, lineItem) => sum + lineItem.qty, 0);
  if (bundleQty > MAX_BUNDLE_PER_CUSTOMER) {
    appendFieldError("menu_items", `Paket Bara maksimal ${MAX_BUNDLE_PER_CUSTOMER} per pelanggan`);
  }
  const totalQty = mergedLineItems.reduce((sum, lineItem) => sum + lineItem.qty, 0);
  if (totalQty > MAX_TOTAL_QTY_PER_ORDER) {
    appendFieldError("menu_items", `total qty maksimal ${MAX_TOTAL_QTY_PER_ORDER} per pesanan`);
  }

  if (Object.keys(fieldErrors).length > 0 || !usernameValidation.valid) {
    return { valid: false, message: collectFirstMessage(fieldErrors), fields: fieldErrors };
  }
  return {
    valid: true,
    checkout: {
      username: usernameValidation.username,
      lineItems: mergedLineItems,
      paymentMethod: parsed.data.payment_method,
    },
    strippedFields,
  };
}

export interface MenuCacheStore {
  readonly read: () => Promise<RedisOutcome<string | null>>;
  readonly write: (serializedMenu: string) => Promise<RedisOutcome<true>>;
}

export interface MenuPriceReader {
  readonly readPricesByName: () => Promise<ReadonlyMap<string, number>>;
}

export interface MenuPriceSource {
  readonly loadUnitPrices: () => Promise<ReadonlyMap<string, number>>;
}

export const MENU_PRICE_CACHE_TTL_SECONDS = 15;

const MENU_CACHE_PAYLOAD_SCHEMA = z.strictObject({
  version: z.string(),
  items: z.array(z.strictObject({ key: z.string(), unit_price: z.number().int().positive() })),
});

const MENU_ITEM_KEYS: readonly string[] = MENU_ITEMS.map((item) => buildMenuItemKey(item.name, item.variant));

export function serializeMenuCache(unitPrices: ReadonlyMap<string, number>): string {
  return JSON.stringify({
    version: MENU_CATALOG_VERSION,
    items: MENU_ITEM_KEYS.flatMap((key) => {
      const unitPrice = unitPrices.get(key);
      return unitPrice === undefined ? [] : [{ key, unit_price: unitPrice }];
    }),
  });
}

function parseCachedPrices(serializedMenu: string): ReadonlyMap<string, number> | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(serializedMenu);
  } catch {
    return null;
  }
  const parsed = MENU_CACHE_PAYLOAD_SCHEMA.safeParse(decoded);
  if (!parsed.success || parsed.data.version !== MENU_CATALOG_VERSION) {
    return null;
  }
  const cachedPrices = new Map(parsed.data.items.map((item) => [item.key, item.unit_price] as const));
  return MENU_ITEM_KEYS.every((key) => cachedPrices.has(key)) ? cachedPrices : null;
}

export function unitPricesToNameMap(unitPrices: ReadonlyMap<string, number>): Record<string, number> {
  return Object.fromEntries(
    MENU_ITEMS.flatMap((item) => {
      const unitPrice = unitPrices.get(buildMenuItemKey(item.name, item.variant));
      return unitPrice === undefined ? [] : [[item.name, unitPrice] as const];
    }),
  );
}

export function createMenuPriceSource(store: MenuCacheStore, reader: MenuPriceReader, logger: Logger): MenuPriceSource {
  return {
    loadUnitPrices: async () => {
      const cacheRead = await store.read();
      if (cacheRead.available && cacheRead.value !== null) {
        const cachedPrices = parseCachedPrices(cacheRead.value);
        if (cachedPrices !== null) {
          return cachedPrices;
        }
        logger.warning("menu_cache_stale_or_invalid", { cached_version_expected: MENU_CATALOG_VERSION });
      }
      const pricesByName = await reader.readPricesByName();
      const missingItem = MENU_ITEMS.find((item) => !pricesByName.has(item.name));
      if (missingItem !== undefined) {
        throw new DatabaseUnavailableError(`harga menu ${missingItem.name} belum diatur`);
      }
      const unitPrices = new Map(
        MENU_ITEMS.map((item) => [buildMenuItemKey(item.name, item.variant), pricesByName.get(item.name) ?? 0] as const),
      );
      if (cacheRead.available) {
        await store.write(serializeMenuCache(unitPrices));
      }
      return unitPrices;
    },
  };
}

export function createRedisMenuCacheStore(logger: Logger): MenuCacheStore {
  return {
    read: () =>
      attemptRedisOperation(
        "menu_cache_read",
        async (redis) => {
          const storedValue = await redis.get<string>(MENU_CACHE_KEY);
          return typeof storedValue === "string" ? storedValue : null;
        },
        logger,
      ),
    write: (serializedMenu) =>
      attemptRedisOperation(
        "menu_cache_write",
        async (redis) => {
          await redis.set(MENU_CACHE_KEY, serializedMenu, { ex: MENU_PRICE_CACHE_TTL_SECONDS });
          return true as const;
        },
        logger,
      ),
  };
}

const PROOF_REJECTION_MESSAGES: Readonly<Record<ProofRejection, string>> = {
  bukti_tidak_valid: "Pesanan belum bisa dikirim dari perangkat ini. Muat ulang halaman lalu coba lagi.",
  bukti_kedaluwarsa: "Halaman sudah terbuka terlalu lama. Tekan pesan sekali lagi.",
  bukti_terpakai: "Permintaan ini sudah pernah dipakai. Tekan pesan sekali lagi.",
};

export interface CheckoutDependencies {
  readonly allowedOriginPolicy: AllowedOriginPolicy;
  readonly rateLimiter: RateLimiter;
  readonly idempotencyStore: IdempotencyStore;
  readonly checkoutProof: CheckoutProofVerifier;
  readonly menuPriceSource: MenuPriceSource;
  readonly queueDatabase: QueueDatabase;
  readonly statusReader: OrderStatusReader;
  readonly storeStatusReader: StoreStatusReader;
  readonly randomIntBelow: RandomIntBelow;
  readonly logger: Logger;
  readonly sleep: (durationMs: number) => Promise<void>;
  readonly nowEpochMs: () => number;
}

class PriceIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PriceIntegrityError";
  }
}

export interface OrderSubtotals {
  readonly discountableSubtotal: number;
  readonly bundleSubtotal: number;
  readonly bundleQty: number;
}

export function computeOrderSubtotals(
  lineItems: readonly OrderLineItem[],
  unitPrices: ReadonlyMap<string, number>,
): OrderSubtotals {
  return lineItems.reduce<OrderSubtotals>(
    (subtotals, lineItem) => {
      const key = buildMenuItemKey(lineItem.name, lineItem.variant);
      const unitPrice = unitPrices.get(key);
      const menuItem = findMenuItem(lineItem.name, lineItem.variant);
      if (unitPrice === undefined || !Number.isInteger(unitPrice) || unitPrice <= 0 || menuItem === undefined) {
        throw new PriceIntegrityError(`harga tidak tersedia untuk ${key}`);
      }
      const lineTotal = unitPrice * lineItem.qty;
      return menuItem.kind === "paket"
        ? {
            ...subtotals,
            bundleSubtotal: subtotals.bundleSubtotal + lineTotal,
            bundleQty: subtotals.bundleQty + lineItem.qty,
          }
        : { ...subtotals, discountableSubtotal: subtotals.discountableSubtotal + lineTotal };
    },
    { discountableSubtotal: 0, bundleSubtotal: 0, bundleQty: 0 },
  );
}

export interface OrderPricing {
  readonly rarity: Rarity;
  readonly discountPercent: number;
  readonly discountAmount: number;
  readonly totalBeforeDiscount: number;
  readonly totalFinal: number;
}

export function priceOrder(subtotals: OrderSubtotals, rarity: Rarity): OrderPricing {
  const totalBeforeDiscount = subtotals.discountableSubtotal + subtotals.bundleSubtotal;
  if (subtotals.discountableSubtotal === 0) {
    return { rarity, discountPercent: 0, discountAmount: 0, totalBeforeDiscount, totalFinal: totalBeforeDiscount };
  }
  const discount = calculateDiscount(subtotals.discountableSubtotal, rarity);
  return {
    rarity,
    discountPercent: discount.discountPercent,
    discountAmount: discount.discountAmount,
    totalBeforeDiscount,
    totalFinal: totalBeforeDiscount - discount.discountAmount,
  };
}

class TotalOutOfRangeError extends Error {
  constructor() {
    super("total pesanan di luar batas wajar");
    this.name = "TotalOutOfRangeError";
  }
}

export class PendingOrderError extends Error {
  readonly queueCode: string;

  constructor(queueCode: string) {
    super(`pesanan ${queueCode} masih menunggu validasi kasir`);
    this.name = "PendingOrderError";
    this.queueCode = queueCode;
  }
}

export function readPendingOrderId(request: Request): string | null {
  const cookieHeader = request.headers.get("cookie");
  if (cookieHeader === null) {
    return null;
  }
  const matchingPair = cookieHeader
    .split(";")
    .map((pair) => pair.trim())
    .find((pair) => pair.startsWith(`${PENDING_ORDER_COOKIE}=`));
  const orderId = matchingPair?.slice(PENDING_ORDER_COOKIE.length + 1) ?? null;
  return orderId !== null && UUID_PATTERN.test(orderId) ? orderId.toLowerCase() : null;
}

export function buildPendingOrderCookie(orderId: string): string {
  return [
    `${PENDING_ORDER_COOKIE}=${orderId}`,
    "Path=/",
    "HttpOnly",
    "Secure",
    "SameSite=Strict",
    `Max-Age=${PENDING_ORDER_COOKIE_TTL_SECONDS}`,
  ].join("; ");
}

async function assertStoreOpen(dependencies: CheckoutDependencies, requestId: string): Promise<void> {
  let storeStatus: StoreStatus;
  try {
    storeStatus = await dependencies.storeStatusReader.readStoreStatus();
  } catch (error) {
    dependencies.logger.warning("store_status_read_failed", { request_id: requestId, reason: describeError(error) });
    return;
  }
  if (!storeStatus.open) {
    throw new StoreClosedError(storeStatus.closedMessage);
  }
}

async function assertNoPendingOrder(pendingOrderId: string | null, dependencies: CheckoutDependencies): Promise<void> {
  if (pendingOrderId === null) {
    return;
  }
  let snapshot: OrderStatusSnapshot | null;
  try {
    snapshot = await dependencies.statusReader.readStatus(pendingOrderId);
  } catch (error) {
    throw new QueueSequenceUnavailableError("status pesanan sebelumnya tidak bisa dibaca", { cause: error });
  }
  if (snapshot !== null && snapshot.status === "menunggu_bayar") {
    throw new PendingOrderError(snapshot.queueCode);
  }
}

async function placeOrder(
  checkout: ValidatedCheckout,
  dependencies: CheckoutDependencies,
  requestId: string,
  pendingOrderId: string | null,
): Promise<CheckoutResult> {
  await assertStoreOpen(dependencies, requestId);
  await assertNoPendingOrder(pendingOrderId, dependencies);
  const unitPrices = await dependencies.menuPriceSource.loadUnitPrices();
  const subtotals = computeOrderSubtotals(checkout.lineItems, unitPrices);
  const totalBeforeDiscount = subtotals.discountableSubtotal + subtotals.bundleSubtotal;
  if (totalBeforeDiscount > MAX_ORDER_TOTAL_RUPIAH) {
    throw new TotalOutOfRangeError();
  }
  const rarity = reroll(dependencies.randomIntBelow);
  const discount = priceOrder(subtotals, rarity);
  const persistedOrder = await dependencies.queueDatabase.createOrderWithQueueNumber({
    username: checkout.username,
    menuItems: checkout.lineItems,
    totalBeforeDiscount,
    rarity: discount.rarity,
    discountPercent: discount.discountPercent,
    totalFinal: discount.totalFinal,
    paymentMethod: checkout.paymentMethod,
    bundleQty: subtotals.bundleQty,
  });
  if (persistedOrder.totalFinal !== discount.totalFinal || persistedOrder.rarity !== discount.rarity) {
    throw new QueueSequenceUnavailableError("nilai order tersimpan tidak cocok dengan hasil perhitungan server");
  }
  dependencies.logger.business("checkout_succeeded", {
    request_id: requestId,
    order_id: persistedOrder.id,
    queue_code: persistedOrder.queueCode,
    total_before_discount: totalBeforeDiscount,
    total_final: persistedOrder.totalFinal,
    rarity: discount.rarity,
    discount_percent: discount.discountPercent,
    payment_method: persistedOrder.paymentMethod,
    bundle_qty: subtotals.bundleQty,
    created_at: persistedOrder.createdAt,
  });
  return {
    id: persistedOrder.id,
    queue_code: persistedOrder.queueCode,
    rarity: discount.rarity,
    discount_percent: discount.discountPercent,
    total_before_discount: totalBeforeDiscount,
    total_final: persistedOrder.totalFinal,
    status: "menunggu_bayar",
    qr_image_url: QR_IMAGE_URL,
    payment_method: persistedOrder.paymentMethod,
    bundle_qty: subtotals.bundleQty,
  };
}

function deserializeCheckoutResult(serializedResult: string): CheckoutResult | null {
  try {
    const parsed = CHECKOUT_RESULT_SCHEMA.safeParse(JSON.parse(serializedResult));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function handleCreateOrder(
  request: Request,
  requestId: string,
  dependencies: CheckoutDependencies,
): Promise<Response> {
  const { logger } = dependencies;
  const clientIp = resolveClientIp(request);

  if (!isRequestOriginAllowed(request, dependencies.allowedOriginPolicy)) {
    logger.security("checkout_origin_rejected", { request_id: requestId, ip: clientIp });
    return errorResponse(requestId, 403, "forbidden_origin", "Origin tidak diizinkan");
  }

  const idempotencyKey = request.headers.get("idempotency-key");
  if (!isValidIdempotencyKey(idempotencyKey)) {
    return errorResponse(requestId, 400, "invalid_idempotency_key", "idempotency key tidak valid");
  }

  const bodyResult = await readJsonBody(request, requestId);
  if (!bodyResult.ok) {
    return bodyResult.response;
  }

  const validation = validateCheckoutPayload(bodyResult.value);
  if (!validation.valid) {
    return errorResponse(requestId, 400, "validation_failed", validation.message, { fields: validation.fields });
  }
  if (validation.strippedFields.length > 0) {
    logger.security("checkout_server_controlled_fields_ignored", {
      request_id: requestId,
      ip: clientIp,
      fields: validation.strippedFields.join(","),
    });
  }

  const rateLimit = await consumeRateLimits(dependencies.rateLimiter, [
    { subject: clientIp, policy: CHECKOUT_RATE_LIMIT_PER_IP },
    { subject: "all", policy: CHECKOUT_RATE_LIMIT_GLOBAL },
  ]);
  if (rateLimit.blockingDecision !== null) {
    logger.security("checkout_rate_limited", {
      request_id: requestId,
      ip: clientIp,
      retry_after_seconds: rateLimit.blockingDecision.retryAfterSeconds,
    });
    return errorResponse(
      requestId,
      429,
      "rate_limited",
      `Terlalu banyak percobaan. Coba lagi dalam ${rateLimit.blockingDecision.retryAfterSeconds} detik.`,
      { headers: buildRateLimitHeaders(rateLimit.blockingDecision) },
    );
  }
  const rateLimitHeaders = buildRateLimitHeaders(rateLimit.headerDecision);

  const proofVerification = await dependencies.checkoutProof.verify(request.headers.get(CHECKOUT_PROOF_HEADER), idempotencyKey);
  if (!proofVerification.ok) {
    logger.security("checkout_proof_rejected", { request_id: requestId, ip: clientIp, reason: proofVerification.reason });
    return errorResponse(
      requestId,
      proofVerification.reason === "bukti_terpakai" ? 409 : 400,
      proofVerification.reason,
      PROOF_REJECTION_MESSAGES[proofVerification.reason],
      { headers: rateLimitHeaders },
    );
  }

  try {
    const execution = await executeIdempotently<CheckoutResult>({
      store: dependencies.idempotencyStore,
      idempotencyKey,
      execute: () => placeOrder(validation.checkout, dependencies, requestId, readPendingOrderId(request)),
      serialize: (result) => JSON.stringify(result),
      deserialize: deserializeCheckoutResult,
      logger,
      sleep: dependencies.sleep,
      nowEpochMs: dependencies.nowEpochMs,
    });
    if (execution.kind === "in_progress") {
      return errorResponse(
        requestId,
        409,
        "request_in_progress",
        "Pesanan yang sama sedang diproses. Tunggu sebentar lalu coba lagi.",
        { headers: rateLimitHeaders },
      );
    }
    const successResponse = jsonResponse(execution.result, {
      status: 200,
      requestId,
      headers: { ...rateLimitHeaders, "Idempotent-Replayed": execution.kind === "replayed" ? "true" : "false" },
    });
    successResponse.headers.append("Set-Cookie", buildPendingOrderCookie(execution.result.id));
    return successResponse;
  } catch (error) {
    if (error instanceof BundleUnavailableError) {
      return errorResponse(
        requestId,
        409,
        error.reason,
        error.reason === "paket_habis"
          ? "Paket Bara sudah habis. Hapus paket dari pesanan untuk lanjut."
          : `Nama ${validation.checkout.username} baru saja beli Paket Bara. Bisa beli lagi dalam ${formatWaitDuration(error.waitSeconds)}.`,
        { headers: rateLimitHeaders },
      );
    }
    if (error instanceof StockUnavailableError) {
      logger.info("checkout_blocked_stock", { request_id: requestId, codes: error.codes.join(",") });
      return errorResponse(requestId, 409, "stok_habis", describeStockShortage(error.codes), { headers: rateLimitHeaders });
    }
    if (error instanceof StoreClosedError) {
      logger.info("checkout_blocked_store_closed", { request_id: requestId });
      return errorResponse(requestId, 409, "toko_tutup", error.closedMessage, { headers: rateLimitHeaders });
    }
    if (error instanceof PendingOrderError) {
      logger.info("checkout_blocked_pending_order", { request_id: requestId, queue_code: error.queueCode });
      return errorResponse(
        requestId,
        409,
        "pending_order",
        `Pesanan #${error.queueCode} kamu masih menunggu dicek kasir. Bayar dulu dan tunggu dikonfirmasi, baru bisa pesan lagi.`,
        { headers: rateLimitHeaders },
      );
    }
    if (error instanceof TotalOutOfRangeError) {
      logger.security("checkout_total_anomaly", { request_id: requestId, ip: clientIp });
      return errorResponse(requestId, 400, "total_out_of_range", "Total pesanan melebihi batas wajar", {
        headers: rateLimitHeaders,
      });
    }
    if (error instanceof QueueSequenceUnavailableError || error instanceof DatabaseUnavailableError) {
      logger.error("checkout_database_failed", { request_id: requestId, reason: describeError(error) });
      return errorResponse(
        requestId,
        503,
        "service_unavailable",
        "Sistem pesanan sedang sibuk. Coba lagi sebentar lagi.",
        { headers: rateLimitHeaders },
      );
    }
    const isKnownComputationError =
      error instanceof DiscountCalculationError || error instanceof RarityRollError || error instanceof PriceIntegrityError;
    logger.critical(isKnownComputationError ? "checkout_computation_failed" : "checkout_unexpected_error", {
      request_id: requestId,
      reason: describeError(error),
    });
    return errorResponse(requestId, 500, "internal_error", "Terjadi kesalahan di server. Pesanan tidak dibuat.", {
      headers: rateLimitHeaders,
    });
  }
}

export interface OrderStatusCacheStore {
  readonly read: (orderId: string) => Promise<RedisOutcome<string | null>>;
  readonly write: (orderId: string, serializedStatus: string, ttlSeconds: number) => Promise<RedisOutcome<true>>;
}

export function buildOrderStatusCacheKey(orderId: string): string {
  return `order:status:${orderId.toLowerCase()}`;
}

export function createRedisOrderStatusCacheStore(logger: Logger): OrderStatusCacheStore {
  return {
    read: (orderId) =>
      attemptRedisOperation(
        "order_status_cache_read",
        async (redis) => {
          const storedValue = await redis.get<string>(buildOrderStatusCacheKey(orderId));
          return typeof storedValue === "string" ? storedValue : null;
        },
        logger,
      ),
    write: (orderId, serializedStatus, ttlSeconds) =>
      attemptRedisOperation(
        "order_status_cache_write",
        async (redis) => {
          await redis.set(buildOrderStatusCacheKey(orderId), serializedStatus, { ex: ttlSeconds });
          return true as const;
        },
        logger,
      ),
  };
}

export interface OrderStatusDependencies {
  readonly statusReader: OrderStatusReader;
  readonly statusCache: OrderStatusCacheStore;
  readonly rateLimiter: RateLimiter;
  readonly logger: Logger;
}

const ORDER_STATUS_PAYLOAD_SCHEMA = z.strictObject({
  id: z.uuid(),
  status: z.enum(ORDER_STATUSES),
  queue_code: z.string().min(1),
  antrian_di_depan: z.number().int().nonnegative(),
});

export type OrderStatusPayload = z.infer<typeof ORDER_STATUS_PAYLOAD_SCHEMA>;

function parseCachedStatus(serializedStatus: string): OrderStatusPayload | null {
  try {
    const parsed = ORDER_STATUS_PAYLOAD_SCHEMA.safeParse(JSON.parse(serializedStatus));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function handleGetOrderStatus(
  request: Request,
  requestId: string,
  orderId: string,
  dependencies: OrderStatusDependencies,
): Promise<Response> {
  const { logger } = dependencies;
  if (!UUID_PATTERN.test(orderId)) {
    return errorResponse(requestId, 400, "invalid_order_id", "id pesanan tidak valid");
  }
  const normalizedOrderId = orderId.toLowerCase();
  const clientIp = resolveClientIp(request);

  const rateLimit = await consumeRateLimits(dependencies.rateLimiter, [
    { subject: clientIp, policy: ORDER_STATUS_RATE_LIMIT_PER_IP },
    { subject: "all", policy: ORDER_STATUS_RATE_LIMIT_GLOBAL },
  ]);
  if (rateLimit.blockingDecision !== null) {
    logger.security("order_status_rate_limited", { request_id: requestId, ip: clientIp });
    return errorResponse(requestId, 429, "rate_limited", "Terlalu sering mengecek status. Tunggu sebentar.", {
      headers: buildRateLimitHeaders(rateLimit.blockingDecision),
    });
  }
  const rateLimitHeaders = buildRateLimitHeaders(rateLimit.headerDecision);

  const cachedRead = await dependencies.statusCache.read(normalizedOrderId);
  if (cachedRead.available && cachedRead.value !== null) {
    const cachedStatus = parseCachedStatus(cachedRead.value);
    if (cachedStatus !== null && cachedStatus.id === normalizedOrderId) {
      return jsonResponse(cachedStatus, { status: 200, requestId, headers: { ...rateLimitHeaders, "X-Cache": "HIT" } });
    }
  }

  let snapshot: OrderStatusSnapshot | null;
  try {
    snapshot = await dependencies.statusReader.readStatus(normalizedOrderId);
  } catch (error) {
    logger.error("order_status_database_failed", {
      request_id: requestId,
      reason: error instanceof DatabaseUnavailableError ? error.message : describeError(error),
    });
    return errorResponse(requestId, 503, "service_unavailable", "Status pesanan belum bisa dicek. Coba lagi sebentar.", {
      headers: rateLimitHeaders,
    });
  }
  if (snapshot === null) {
    return errorResponse(requestId, 404, "order_not_found", "Pesanan tidak ditemukan", { headers: rateLimitHeaders });
  }
  const payload: OrderStatusPayload = {
    id: normalizedOrderId,
    status: snapshot.status,
    queue_code: snapshot.queueCode,
    antrian_di_depan: snapshot.ordersAhead,
  };
  if (cachedRead.available) {
    await dependencies.statusCache.write(normalizedOrderId, JSON.stringify(payload), ORDER_STATUS_CACHE_TTL_SECONDS);
  }
  return jsonResponse(payload, { status: 200, requestId, headers: { ...rateLimitHeaders, "X-Cache": "MISS" } });
}

export async function handleGetMyOrderStatus(
  request: Request,
  requestId: string,
  dependencies: OrderStatusDependencies,
): Promise<Response> {
  const pendingOrderId = readPendingOrderId(request);
  if (pendingOrderId === null) {
    return errorResponse(requestId, 404, "no_active_order", "Belum ada pesanan dari perangkat ini");
  }
  return handleGetOrderStatus(request, requestId, pendingOrderId, dependencies);
}

export interface BundleStatusDependencies {
  readonly bundleStatusReader: BundleStatusReader;
  readonly storeStatusReader: StoreStatusReader;
  readonly menuPriceSource: MenuPriceSource;
  readonly rateLimiter: RateLimiter;
  readonly logger: Logger;
}

export async function handleGetBundleStatus(
  request: Request,
  requestId: string,
  dependencies: BundleStatusDependencies,
): Promise<Response> {
  const clientIp = resolveClientIp(request);
  const rateLimit = await consumeRateLimits(dependencies.rateLimiter, [
    { subject: clientIp, policy: ORDER_STATUS_RATE_LIMIT_PER_IP },
    { subject: "all", policy: ORDER_STATUS_RATE_LIMIT_GLOBAL },
  ]);
  if (rateLimit.blockingDecision !== null) {
    return errorResponse(requestId, 429, "rate_limited", "Terlalu sering mengecek stok. Tunggu sebentar.", {
      headers: buildRateLimitHeaders(rateLimit.blockingDecision),
    });
  }
  try {
    const usernameValidation = validateUsername(new URL(request.url).searchParams.get("username") ?? "");
    const [status, unitPrices, storeStatus] = await Promise.all([
      dependencies.bundleStatusReader.readBundleStatus(usernameValidation.valid ? usernameValidation.username : null),
      dependencies.menuPriceSource.loadUnitPrices(),
      dependencies.storeStatusReader.readStoreStatus(),
    ]);
    const pricesByName = unitPricesToNameMap(unitPrices);
    return jsonResponse(
      {
        sisa: status.remaining,
        tunggu_detik: status.waitSeconds,
        jeda_detik: BUNDLE_COOLDOWN_SECONDS,
        harga: pricesByName["Paket Bara"] ?? null,
        harga_menu: pricesByName,
        toko: { buka: storeStatus.open, pesan: storeStatus.closedMessage },
        stok_menu: status.menuStock,
      },
      { status: 200, requestId, headers: buildRateLimitHeaders(rateLimit.headerDecision) },
    );
  } catch (error) {
    dependencies.logger.error("bundle_status_failed", { request_id: requestId, reason: describeError(error) });
    return errorResponse(requestId, 503, "service_unavailable", "Stok paket belum bisa dicek.");
  }
}
