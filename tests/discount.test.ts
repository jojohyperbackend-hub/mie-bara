import { describe, expect, it } from "vitest";
import {
  calculateDiscount,
  cryptoRandomIntBelow,
  DISCOUNT_PERCENT_AT_OR_ABOVE_THRESHOLD,
  DISCOUNT_PERCENT_BELOW_THRESHOLD,
  DISCOUNT_THRESHOLD,
  DiscountCalculationError,
  RARITY_ROLL_BANDS,
  RARITY_VALUES,
  rarityFromRoll,
  RarityRollError,
  reroll,
  ROLL_RANGE_SIZE,
  type Rarity,
} from "../lib/discount";

describe("calculateDiscount", () => {
  it("T1: total 17000 dengan rarity 10 menghasilkan diskon 4.9%, potongan Rp833 dibulatkan ke Rp800, total_final 16200", () => {
    const result = calculateDiscount(17_000, 10);
    expect(result.discountPercent).toBe(4.9);
    expect(result.rawDiscountAmount).toBe(833);
    expect(result.discountAmount).toBe(800);
    expect(result.totalFinal).toBe(16_200);
  });

  it("T2: total 25000 dengan rarity 0 menghasilkan diskon 50% dan total_final 12500", () => {
    const result = calculateDiscount(25_000, 0);
    expect(result.discountPercent).toBe(50);
    expect(result.totalFinal).toBe(12_500);
  });

  it("T3: total persis 20000 masuk kategori >= 20000", () => {
    RARITY_VALUES.forEach((rarity) => {
      expect(calculateDiscount(DISCOUNT_THRESHOLD, rarity).discountPercent).toBe(
        DISCOUNT_PERCENT_AT_OR_ABOVE_THRESHOLD[rarity],
      );
    });
    expect(calculateDiscount(DISCOUNT_THRESHOLD - 1, 0).discountPercent).toBe(DISCOUNT_PERCENT_BELOW_THRESHOLD[0]);
  });

  it("T5: rarity di luar {0,5,10,15} melempar error eksplisit", () => {
    [1, 7, 20, -5, Number.NaN, 2.5].forEach((invalidRarity) => {
      expect(() => calculateDiscount(10_000, invalidRarity)).toThrow(DiscountCalculationError);
    });
  });

  it("T6: total_before_discount 0 melempar error eksplisit", () => {
    expect(() => calculateDiscount(0, 15)).toThrow(DiscountCalculationError);
    expect(() => calculateDiscount(-1000, 15)).toThrow(DiscountCalculationError);
    expect(() => calculateDiscount(1000.5, 15)).toThrow(DiscountCalculationError);
  });

  it("setiap kombinasi rarity dan kategori total menghasilkan persentase sesuai tabel PRD", () => {
    const expectedBelow: Record<Rarity, number> = { 0: 70, 5: 25, 10: 4.9, 15: 0.1 };
    const expectedAbove: Record<Rarity, number> = { 0: 50, 5: 30, 10: 15, 15: 5 };
    RARITY_VALUES.forEach((rarity) => {
      expect(calculateDiscount(19_999, rarity).discountPercent).toBe(expectedBelow[rarity]);
      expect(calculateDiscount(20_000, rarity).discountPercent).toBe(expectedAbove[rarity]);
    });
  });

  it("menghitung potongan dengan round half up lalu membulatkan ke bawah per Rp100", () => {
    expect(calculateDiscount(15, 10).rawDiscountAmount).toBe(1);
    expect(calculateDiscount(500, 15).rawDiscountAmount).toBe(1);
    expect(calculateDiscount(7_000, 15)).toMatchObject({ rawDiscountAmount: 7, discountAmount: 0, totalFinal: 7_000 });
    expect(calculateDiscount(14_000, 10)).toMatchObject({ rawDiscountAmount: 686, discountAmount: 600, totalFinal: 13_400 });
    expect(calculateDiscount(17_000, 0)).toMatchObject({ rawDiscountAmount: 11_900, discountAmount: 11_900, totalFinal: 5_100 });
    expect(calculateDiscount(27_000, 15)).toMatchObject({ rawDiscountAmount: 1_350, discountAmount: 1_300, totalFinal: 25_700 });
  });

  it("total_final selalu kelipatan Rp100 untuk harga menu, tidak pernah naik, dan selalu dalam batas", () => {
    for (let total = 3_000; total <= 140_000; total += 1_000) {
      RARITY_VALUES.forEach((rarity) => {
        const result = calculateDiscount(total, rarity);
        expect(result.totalFinal % 100).toBe(0);
        expect(result.discountAmount).toBeLessThanOrEqual(result.rawDiscountAmount);
        expect(result.discountAmount % 100).toBe(0);
      });
    }
    for (let total = 1; total <= 40_000; total += 997) {
      RARITY_VALUES.forEach((rarity) => {
        const result = calculateDiscount(total, rarity);
        expect(result.totalFinal).toBeGreaterThanOrEqual(0);
        expect(result.totalFinal).toBeLessThanOrEqual(total);
        expect(Number.isInteger(result.totalFinal)).toBe(true);
      });
    }
  });
});

describe("reroll", () => {
  it("T4: distribusi 100.000 reroll mendekati 5/15/30/50 persen dengan toleransi 1%", () => {
    const sampleSize = 100_000;
    const counts = new Map<Rarity, number>(RARITY_VALUES.map((rarity) => [rarity, 0]));
    for (let index = 0; index < sampleSize; index += 1) {
      const rarity = reroll();
      counts.set(rarity, (counts.get(rarity) ?? 0) + 1);
    }
    const expectedShare: Record<Rarity, number> = { 0: 0.05, 5: 0.15, 10: 0.3, 15: 0.5 };
    RARITY_VALUES.forEach((rarity) => {
      const observedShare = (counts.get(rarity) ?? 0) / sampleSize;
      expect(Math.abs(observedShare - expectedShare[rarity])).toBeLessThanOrEqual(0.01);
    });
  });

  it("total probabilitas band rarity tepat 100% dan setiap roll punya band", () => {
    const lastBand = RARITY_ROLL_BANDS[RARITY_ROLL_BANDS.length - 1];
    expect(lastBand?.rollUpperBoundExclusive).toBe(ROLL_RANGE_SIZE);
    const counts = new Map<Rarity, number>();
    for (let roll = 0; roll < ROLL_RANGE_SIZE; roll += 1) {
      const rarity = rarityFromRoll(roll);
      counts.set(rarity, (counts.get(rarity) ?? 0) + 1);
    }
    expect(Object.fromEntries(counts)).toEqual({ 0: 5, 5: 15, 10: 30, 15: 50 });
  });

  it("mendukung random terinjeksi untuk reproducibility di test", () => {
    expect(reroll(() => 0)).toBe(0);
    expect(reroll(() => 4)).toBe(0);
    expect(reroll(() => 5)).toBe(5);
    expect(reroll(() => 19)).toBe(5);
    expect(reroll(() => 20)).toBe(10);
    expect(reroll(() => 49)).toBe(10);
    expect(reroll(() => 50)).toBe(15);
    expect(reroll(() => 99)).toBe(15);
  });

  it("menolak hasil roll di luar rentang dan batas random tidak valid", () => {
    expect(() => reroll(() => 100)).toThrow(RarityRollError);
    expect(() => reroll(() => -1)).toThrow(RarityRollError);
    expect(() => reroll(() => 3.5)).toThrow(RarityRollError);
    expect(() => cryptoRandomIntBelow(0)).toThrow(RarityRollError);
  });

  it("CSPRNG selalu menghasilkan bilangan dalam rentang", () => {
    for (let index = 0; index < 10_000; index += 1) {
      const value = cryptoRandomIntBelow(ROLL_RANGE_SIZE);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(ROLL_RANGE_SIZE);
    }
  });
});
