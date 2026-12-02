import { describe, expect, it } from "vitest";
import { BUNDLE_SKU, bundleNormalPrice, computeStockAllowance, MENU_ITEMS, parseMenuPriceMap } from "../lib/menu";
import {
  BUNDLE_COOLDOWN_SECONDS,
  describeStockShortage,
  detectStockRejection,
  formatWaitDuration,
  parseBundleWaitSeconds,
} from "../lib/queue";

const SKU_BY_NAME = Object.fromEntries(MENU_ITEMS.map((item) => [item.name, item.sku]));

function skuOf(name: string): string {
  const sku = SKU_BY_NAME[name];
  if (sku === undefined) {
    throw new Error(`menu ${name} tidak ada`);
  }
  return sku;
}

describe("batas stok di halaman menu", () => {
  const stock = { "Paket Bara": 3, "Mie Bara": 4, "Es Teh": 2, "Milk Tea": 0 };

  it("tanpa data stok semua menu tidak dibatasi", () => {
    expect(Object.values(computeStockAllowance(null, {})).every((allowance) => allowance === null)).toBe(true);
  });

  it("paket memakai stok Mie Bara dan Es Teh, jadi batas menu lain ikut turun", () => {
    const allowance = computeStockAllowance(stock, { [BUNDLE_SKU]: 1, [skuOf("Mie Bara")]: 2 });
    expect(allowance[skuOf("Mie Bara")]).toBe(3);
    expect(allowance[skuOf("Es Teh")]).toBe(1);
    expect(allowance[skuOf("Milk Tea")]).toBe(0);
    expect(allowance[BUNDLE_SKU]).toBe(2);
  });

  it("batas paket ikut turun kalau Es Teh sudah diambil semua", () => {
    const allowance = computeStockAllowance(stock, { [skuOf("Es Teh")]: 2 });
    expect(allowance[BUNDLE_SKU]).toBe(0);
  });

  it("menu tanpa data stok dianggap tidak dibatasi", () => {
    expect(computeStockAllowance({ "Mie Bara": 1 }, {})[skuOf("Milk Tea")]).toBeNull();
  });
});

describe("penolakan stok dari database", () => {
  it("membaca kode stok dari detail error dan membuang kode asing", () => {
    expect(detectStockRejection("stok_habis", "mie_bara,es_teh,nasi")).toEqual(["mie_bara", "es_teh"]);
    expect(detectStockRejection("error lain", "mie_bara")).toBeNull();
  });

  it("pesan stok habis menyebut nama menu yang kurang", () => {
    expect(describeStockShortage(["mie_bara", "es_teh"])).toBe("Stok Mie Bara dan Es Teh tidak cukup. Kurangi jumlahnya atau ganti menu lain.");
    expect(describeStockShortage([])).toContain("tidak cukup");
  });
});

describe("jeda paket 3 menit", () => {
  it("detik tunggu dari database dibatasi ke 1..180", () => {
    expect(parseBundleWaitSeconds("95")).toBe(95);
    expect(parseBundleWaitSeconds("999")).toBe(BUNDLE_COOLDOWN_SECONDS);
    expect(parseBundleWaitSeconds("")).toBe(BUNDLE_COOLDOWN_SECONDS);
  });

  it("durasi tunggu ditulis dalam menit dan detik", () => {
    expect(formatWaitDuration(180)).toBe("3 menit");
    expect(formatWaitDuration(95)).toBe("1 menit 35 detik");
    expect(formatWaitDuration(12)).toBe("12 detik");
  });
});

describe("harga menu dari server", () => {
  it("peta harga harus lengkap untuk semua menu", () => {
    expect(parseMenuPriceMap({ "Paket Bara": 28_000, "Mie Bara": 10_000, "Es Teh": 4_000, "Milk Tea": 7_000 })).toEqual({
      "Paket Bara": 28_000,
      "Mie Bara": 10_000,
      "Es Teh": 4_000,
      "Milk Tea": 7_000,
    });
    expect(parseMenuPriceMap({ "Mie Bara": 10_000 })).toBeNull();
    expect(parseMenuPriceMap(null)).toBeNull();
  });

  it("harga normal paket dihitung dari harga Mie Bara dan Es Teh", () => {
    expect(bundleNormalPrice({ "Mie Bara": 20_000, "Es Teh": 10_000 })).toBe(30_000);
    expect(bundleNormalPrice({ "Mie Bara": 20_000 })).toBeNull();
  });
});
