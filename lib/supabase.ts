import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { readRequiredEnv } from "./env";
import type { MenuPriceReader } from "./orders";
import {
  BundleUnavailableError,
  detectBundleRejection,
  parseBundleWaitSeconds,
  detectStockRejection,
  detectStoreClosed,
  StockUnavailableError,
  ORDER_STATUSES,
  QueueSequenceUnavailableError,
  type OrderStatus,
  type QueueDatabase,
} from "./queue";

export const SUPABASE_QUERY_TIMEOUT_MS = 5000;
export const SUPABASE_READ_RETRY_ATTEMPTS = 1;

let cachedServiceRoleClient: SupabaseClient | null = null;

function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(SUPABASE_QUERY_TIMEOUT_MS);
  const combinedSignal =
    init?.signal === undefined || init.signal === null ? timeoutSignal : AbortSignal.any([init.signal, timeoutSignal]);
  return fetch(input, { ...init, signal: combinedSignal });
}

export function getServiceRoleClient(): SupabaseClient {
  if (cachedServiceRoleClient === null) {
    cachedServiceRoleClient = createClient(readRequiredEnv("SUPABASE_URL"), readRequiredEnv("SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: fetchWithTimeout, headers: { "X-Client-Info": "quickorder-client" } },
      db: { schema: "public" },
    });
  }
  return cachedServiceRoleClient;
}

const ORDER_STATUS_SCHEMA = z.enum(ORDER_STATUSES);

const CREATED_ORDER_ROW_SCHEMA = z.object({
  id: z.uuid(),
  queue_code: z.string().min(1),
  rarity: z.coerce.number().int(),
  discount_percent: z.coerce.number(),
  total_final: z.coerce.number().int(),
  status: ORDER_STATUS_SCHEMA,
  created_at: z.string().min(1),
  payment_method: z.enum(["dana", "tunai"]),
});

const ORDER_STATUS_ROW_SCHEMA = z.object({
  status: ORDER_STATUS_SCHEMA,
  queue_code: z.string().min(1),
  di_depan: z.coerce.number().int().nonnegative(),
});

export class DatabaseUnavailableError extends Error {
  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "DatabaseUnavailableError";
  }
}

export function createSupabaseQueueDatabase(client: SupabaseClient = getServiceRoleClient()): QueueDatabase {
  return {
    createOrderWithQueueNumber: async (record) => {
      const { data, error } = await client
        .rpc("create_order", {
          p_username: record.username,
          p_menu_items: record.menuItems,
          p_total_before_discount: record.totalBeforeDiscount,
          p_rarity: record.rarity,
          p_discount_percent: record.discountPercent,
          p_total_final: record.totalFinal,
          p_payment_method: record.paymentMethod,
          p_bundle_qty: record.bundleQty,
        })
        .single();
      if (error !== null) {
        const bundleRejection = detectBundleRejection(`${error.message} ${error.details ?? ""}`);
        if (bundleRejection !== null) {
          throw new BundleUnavailableError(
            bundleRejection,
            bundleRejection === "paket_sudah_dibeli" ? parseBundleWaitSeconds(error.details ?? "") : 0,
          );
        }
        const stockRejection = detectStockRejection(error.message, error.details ?? "");
        if (stockRejection !== null) {
          throw new StockUnavailableError(stockRejection);
        }
        const storeClosed = detectStoreClosed(error.message, error.details ?? "");
        if (storeClosed !== null) {
          throw storeClosed;
        }
        throw new QueueSequenceUnavailableError(`create_order gagal: ${error.message}`, { cause: error });
      }
      const parsedRow = CREATED_ORDER_ROW_SCHEMA.safeParse(data);
      if (!parsedRow.success) {
        throw new QueueSequenceUnavailableError("create_order mengembalikan baris tidak valid");
      }
      return {
        id: parsedRow.data.id,
        queueCode: parsedRow.data.queue_code,
        rarity: parsedRow.data.rarity,
        discountPercent: parsedRow.data.discount_percent,
        totalFinal: parsedRow.data.total_final,
        status: parsedRow.data.status,
        createdAt: parsedRow.data.created_at,
        paymentMethod: parsedRow.data.payment_method,
      };
    },
    restartQueueSequence: async () => {
      const { error } = await client.rpc("reset_queue_seq");
      if (error !== null) {
        throw new QueueSequenceUnavailableError(`reset_queue_seq gagal: ${error.message}`, { cause: error });
      }
    },
  };
}

export interface OrderStatusSnapshot {
  readonly status: OrderStatus;
  readonly queueCode: string;
  readonly ordersAhead: number;
}

export interface OrderStatusReader {
  readonly readStatus: (orderId: string) => Promise<OrderStatusSnapshot | null>;
}

export function createSupabaseOrderStatusReader(client: SupabaseClient = getServiceRoleClient()): OrderStatusReader {
  const readOnce = async (orderId: string): Promise<OrderStatusSnapshot | null> => {
    const { data, error } = await client.rpc("get_order_queue_status", { p_order_id: orderId }).maybeSingle();
    if (error !== null) {
      throw new DatabaseUnavailableError(`gagal membaca status order: ${error.message}`, { cause: error });
    }
    if (data === null) {
      return null;
    }
    const parsedRow = ORDER_STATUS_ROW_SCHEMA.safeParse(data);
    if (!parsedRow.success) {
      throw new DatabaseUnavailableError("baris status order tidak valid");
    }
    return { status: parsedRow.data.status, queueCode: parsedRow.data.queue_code, ordersAhead: parsedRow.data.di_depan };
  };

  return {
    readStatus: async (orderId) => {
      let lastError: unknown = null;
      for (let attempt = 0; attempt <= SUPABASE_READ_RETRY_ATTEMPTS; attempt += 1) {
        try {
          return await readOnce(orderId);
        } catch (error) {
          lastError = error;
        }
      }
      throw lastError instanceof Error ? lastError : new DatabaseUnavailableError("gagal membaca status order");
    },
  };
}

export interface BundleStatus {
  readonly remaining: number;
  readonly waitSeconds: number;
  readonly menuStock: Readonly<Record<string, number>>;
}

export interface BundleStatusReader {
  readonly readBundleStatus: (username: string | null) => Promise<BundleStatus>;
}

const BUNDLE_STATUS_ROW_SCHEMA = z.object({
  sisa: z.coerce.number().int().nonnegative(),
  tunggu_detik: z.coerce.number().int().nonnegative(),
});

const MENU_AVAILABILITY_ROWS_SCHEMA = z.array(
  z.object({ nama_menu: z.string().min(1).max(40), sisa: z.coerce.number().int().nonnegative() }),
);

const MENU_PRICE_ROWS_SCHEMA = z.array(
  z.object({ nama_menu: z.string().min(1).max(40), harga: z.coerce.number().int().positive() }),
);

export function createSupabaseMenuPriceReader(client?: SupabaseClient): MenuPriceReader {
  return {
    readPricesByName: async () => {
      const activeClient = client ?? getServiceRoleClient();
      const { data, error } = await activeClient.from("quickorder_menu_harga").select("nama_menu, harga");
      if (error !== null) {
        throw new DatabaseUnavailableError(`gagal membaca harga menu: ${error.message}`, { cause: error });
      }
      const parsedRows = MENU_PRICE_ROWS_SCHEMA.safeParse(data ?? []);
      if (!parsedRows.success) {
        throw new DatabaseUnavailableError("baris harga menu tidak valid");
      }
      return new Map(parsedRows.data.map((row) => [row.nama_menu, row.harga] as const));
    },
  };
}

export interface StoreStatus {
  readonly open: boolean;
  readonly closedMessage: string;
}

export interface StoreStatusReader {
  readonly readStoreStatus: () => Promise<StoreStatus>;
}

const STORE_STATUS_ROW_SCHEMA = z.object({ buka: z.boolean(), pesan_tutup: z.string().min(1).max(120) });

export function createSupabaseStoreStatusReader(client?: SupabaseClient): StoreStatusReader {
  return {
    readStoreStatus: async () => {
      const activeClient = client ?? getServiceRoleClient();
      const { data, error } = await activeClient.rpc("get_store_status").single();
      if (error !== null) {
        throw new DatabaseUnavailableError(`gagal membaca status toko: ${error.message}`, { cause: error });
      }
      const parsedRow = STORE_STATUS_ROW_SCHEMA.safeParse(data);
      if (!parsedRow.success) {
        throw new DatabaseUnavailableError("status toko tidak valid");
      }
      return { open: parsedRow.data.buka, closedMessage: parsedRow.data.pesan_tutup };
    },
  };
}

export function createSupabaseBundleStatusReader(client?: SupabaseClient): BundleStatusReader {
  return {
    readBundleStatus: async (username) => {
      const activeClient = client ?? getServiceRoleClient();
      const { data, error } = await activeClient.rpc("get_bundle_status_by_username", { p_username: username }).single();
      if (error !== null) {
        throw new DatabaseUnavailableError(`gagal membaca stok paket: ${error.message}`, { cause: error });
      }
      const parsedRow = BUNDLE_STATUS_ROW_SCHEMA.safeParse(data);
      if (!parsedRow.success) {
        throw new DatabaseUnavailableError("baris stok paket tidak valid");
      }
      const { data: availabilityRows, error: availabilityError } = await activeClient.rpc("get_menu_availability");
      if (availabilityError !== null) {
        throw new DatabaseUnavailableError(`gagal membaca stok menu: ${availabilityError.message}`, { cause: availabilityError });
      }
      const parsedAvailability = MENU_AVAILABILITY_ROWS_SCHEMA.safeParse(availabilityRows ?? []);
      if (!parsedAvailability.success) {
        throw new DatabaseUnavailableError("baris stok menu tidak valid");
      }
      return {
        remaining: parsedRow.data.sisa,
        waitSeconds: parsedRow.data.tunggu_detik,
        menuStock: Object.fromEntries(parsedAvailability.data.map((row) => [row.nama_menu, row.sisa])),
      };
    },
  };
}

export async function pingSupabase(client?: SupabaseClient): Promise<boolean> {
  try {
    const activeClient = client ?? getServiceRoleClient();
    const { error } = await activeClient.from("miebaraclient").select("id").limit(1);
    return error === null;
  } catch {
    return false;
  }
}
