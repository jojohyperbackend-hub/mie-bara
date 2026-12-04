import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { NewOrderRecord, OrderStatus, PersistedOrder, QueueDatabase } from "../lib/queue";
import type { MenuPriceReader } from "../lib/orders";
import type { OrderStatusReader, StoreStatusReader } from "../lib/supabase";
import {
  BundleUnavailableError,
  detectBundleRejection,
  detectStockRejection,
  detectStoreClosed,
  parseBundleWaitSeconds,
  StockUnavailableError,
} from "../lib/queue";

const MIGRATIONS_DIRECTORY = fileURLToPath(new URL("../supabase/migrations/", import.meta.url));

const SUPABASE_PLATFORM_BOOTSTRAP_SQL = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create publication supabase_realtime;
`;

export async function createMigratedDatabase(): Promise<PGlite> {
  const database = new PGlite();
  await database.exec(SUPABASE_PLATFORM_BOOTSTRAP_SQL);
  const migrationFiles = readdirSync(MIGRATIONS_DIRECTORY)
    .filter((fileName) => fileName.endsWith(".sql"))
    .sort();
  for (const migrationFile of migrationFiles) {
    await database.exec(readFileSync(join(MIGRATIONS_DIRECTORY, migrationFile), "utf8"));
  }
  return database;
}

interface CreatedOrderRow {
  readonly id: string;
  readonly queue_code: string;
  readonly rarity: number;
  readonly discount_percent: string | number;
  readonly total_final: number;
  readonly status: OrderStatus;
  readonly created_at: Date | string;
  readonly payment_method: "dana" | "tunai";
}

export function createPgliteQueueDatabase(database: PGlite): QueueDatabase {
  return {
    createOrderWithQueueNumber: async (record: NewOrderRecord): Promise<PersistedOrder> => {
      const result = await database
        .query<CreatedOrderRow>("select * from public.create_order($1, $2::jsonb, $3, $4, $5, $6, $7, $8)", [
          record.username,
          JSON.stringify(record.menuItems),
          record.totalBeforeDiscount,
          record.rarity,
          record.discountPercent,
          record.totalFinal,
          record.paymentMethod,
          record.bundleQty,
        ])
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          const detail =
            typeof error === "object" && error !== null && typeof (error as { detail?: unknown }).detail === "string"
              ? (error as { detail: string }).detail
              : "";
          const bundleRejection = detectBundleRejection(message);
          if (bundleRejection !== null) {
            throw new BundleUnavailableError(
              bundleRejection,
              bundleRejection === "paket_sudah_dibeli" ? parseBundleWaitSeconds(detail) : 0,
            );
          }
          const stockRejection = detectStockRejection(message, detail);
          if (stockRejection !== null) {
            throw new StockUnavailableError(stockRejection);
          }
          const storeClosed = detectStoreClosed(message, detail);
          if (storeClosed !== null) {
            throw storeClosed;
          }
          throw error;
        });
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("create_order tidak mengembalikan baris");
      }
      return {
        id: row.id,
        queueCode: row.queue_code,
        rarity: row.rarity,
        discountPercent: Number(row.discount_percent),
        totalFinal: row.total_final,
        status: row.status,
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
        paymentMethod: row.payment_method,
      };
    },
    restartQueueSequence: async () => {
      await database.query("select public.reset_queue_seq()");
    },
  };
}

export async function countOrders(database: PGlite): Promise<number> {
  const result = await database.query<{ readonly total: number }>(
    "select count(*)::int as total from public.miebaraclient",
  );
  return result.rows[0]?.total ?? 0;
}

export async function moveAllOrdersToYesterday(database: PGlite): Promise<void> {
  await database.exec("update public.miebaraclient set created_at = created_at - interval '1 day'");
}

export function createPgliteOrderStatusReader(database: PGlite, onRead: () => void = () => undefined): OrderStatusReader {
  return {
    readStatus: async (orderId) => {
      onRead();
      const result = await database.query<{ status: OrderStatus; queue_code: string; di_depan: number }>(
        "select * from public.get_order_queue_status($1)",
        [orderId],
      );
      const row = result.rows[0];
      return row === undefined ? null : { status: row.status, queueCode: row.queue_code, ordersAhead: row.di_depan };
    },
  };
}

export function createPgliteMenuPriceReader(database: PGlite): MenuPriceReader {
  return {
    readPricesByName: async () => {
      const result = await database.query<{ nama_menu: string; harga: number }>(
        "select nama_menu, harga from public.quickorder_menu_harga",
      );
      return new Map(result.rows.map((row) => [row.nama_menu, row.harga] as const));
    },
  };
}

export function createPgliteStoreStatusReader(database: PGlite): StoreStatusReader {
  return {
    readStoreStatus: async () => {
      const result = await database.query<{ buka: boolean; pesan_tutup: string }>("select * from public.get_store_status()");
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("status toko kosong");
      }
      return { open: row.buka, closedMessage: row.pesan_tutup };
    },
  };
}
