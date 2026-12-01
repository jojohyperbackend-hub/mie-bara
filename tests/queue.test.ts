import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatJakartaDate, shouldResetQueue, type NewOrderRecord, type QueueDatabase } from "../lib/queue";
import { createMigratedDatabase, createPgliteQueueDatabase, moveAllOrdersToYesterday } from "./testDatabase";

const SAMPLE_ORDER: NewOrderRecord = {
  username: "Dimas",
  menuItems: [{ name: "Mie Bara", variant: null, qty: 1 }],
  totalBeforeDiscount: 7_000,
  rarity: 15,
  discountPercent: 0.1,
  totalFinal: 6_993,
paymentMethod: "dana",
bundleQty: 0,
};

describe("nomor antrian queue_seq", () => {
  let database: PGlite;
  let queueDatabase: QueueDatabase;

  beforeEach(async () => {
    database = await createMigratedDatabase();
    queueDatabase = createPgliteQueueDatabase(database);
  });

  afterEach(async () => {
    await database.close();
  });

  it("T7: queue_seq baru menghasilkan queue_code 1 untuk order pertama", async () => {
    const order = await queueDatabase.createOrderWithQueueNumber(SAMPLE_ORDER);
    expect(order.queueCode).toBe("1");
    expect(order.status).toBe("menunggu_bayar");
  });

  it("T8: 100 checkout paralel menghasilkan 100 queue_code unik", async () => {
    await database.query("update public.quickorder_stok set jumlah = 100000");
    const orders = await Promise.all(
      Array.from({ length: 100 }, (_, index) =>
        queueDatabase.createOrderWithQueueNumber({ ...SAMPLE_ORDER, username: `Pelanggan ${index}` }),
      ),
    );
    const uniqueQueueCodes = new Set(orders.map((order) => order.queueCode));
    expect(uniqueQueueCodes.size).toBe(100);
  });

  it("T9: setelah reset di hari baru, queue_code mulai dari 1 lagi", async () => {
    await queueDatabase.createOrderWithQueueNumber(SAMPLE_ORDER);
    await queueDatabase.createOrderWithQueueNumber(SAMPLE_ORDER);
    await moveAllOrdersToYesterday(database);
    await queueDatabase.restartQueueSequence();
    const orderAfterReset = await queueDatabase.createOrderWithQueueNumber(SAMPLE_ORDER);
    expect(orderAfterReset.queueCode).toBe("1");
  });

  it("T9b: reset di tengah hari tidak pernah menghasilkan nomor duplikat di hari yang sama", async () => {
    const firstOrder = await queueDatabase.createOrderWithQueueNumber(SAMPLE_ORDER);
    const secondOrder = await queueDatabase.createOrderWithQueueNumber(SAMPLE_ORDER);
    await queueDatabase.restartQueueSequence();
    const orderAfterReset = await queueDatabase.createOrderWithQueueNumber(SAMPLE_ORDER);
    expect([firstOrder.queueCode, secondOrder.queueCode]).not.toContain(orderAfterReset.queueCode);
    expect(orderAfterReset.queueCode).toBe("3");
  });

  it("T10: insert gagal setelah nomor diambil menghasilkan gap, nomor tidak dipakai ulang", async () => {
    const firstOrder = await queueDatabase.createOrderWithQueueNumber(SAMPLE_ORDER);
    await expect(
      queueDatabase.createOrderWithQueueNumber({ ...SAMPLE_ORDER, totalFinal: SAMPLE_ORDER.totalBeforeDiscount + 1 }),
    ).rejects.toThrow();
    const nextOrder = await queueDatabase.createOrderWithQueueNumber(SAMPLE_ORDER);
    expect(firstOrder.queueCode).toBe("1");
    expect(nextOrder.queueCode).toBe("3");
  });

  it("database menolak rarity di luar {0,5,10,15} lewat constraint CHECK", async () => {
    await expect(
      database.query(
        "select * from public.create_order('X', '[{\"name\":\"Mie Bara\",\"variant\":null,\"qty\":1}]'::jsonb, 10000, 3, 0.1, 9990, 'dana', 0)",
      ),
    ).rejects.toThrow(/rarity/);
  });
});

describe("keputusan reset harian", () => {
  it("memakai tanggal WIB, bukan UTC", () => {
    expect(formatJakartaDate(new Date("2026-11-24T17:30:00.000Z"))).toBe("2026-11-25");
    expect(formatJakartaDate(new Date("2026-11-24T16:59:59.000Z"))).toBe("2026-11-24");
  });

  it("reset hanya kalau tanggal terakhir berbeda dengan hari ini", () => {
    expect(shouldResetQueue("2026-11-25", "2026-11-25")).toBe(false);
    expect(shouldResetQueue("2026-11-24", "2026-11-25")).toBe(true);
    expect(shouldResetQueue(null, "2026-11-25")).toBe(true);
  });
});
