export const RARITY_VALUES = [0, 5, 10, 15] as const;

export type Rarity = (typeof RARITY_VALUES)[number];

export const ROLL_RANGE_SIZE = 100;

export const DISCOUNT_THRESHOLD = 20_000;

export const DISCOUNT_ROUNDING_UNIT_RUPIAH = 100;

interface RarityRollBand {
  readonly rarity: Rarity;
  readonly rollUpperBoundExclusive: number;
}

export const RARITY_ROLL_BANDS: readonly RarityRollBand[] = Object.freeze([
  Object.freeze({ rarity: 0, rollUpperBoundExclusive: 5 }),
  Object.freeze({ rarity: 5, rollUpperBoundExclusive: 20 }),
  Object.freeze({ rarity: 10, rollUpperBoundExclusive: 50 }),
  Object.freeze({ rarity: 15, rollUpperBoundExclusive: 100 }),
]);

export const DISCOUNT_PERCENT_BELOW_THRESHOLD: Readonly<Record<Rarity, number>> = Object.freeze({
  0: 70.0,
  5: 25.0,
  10: 4.9,
  15: 0.1,
});

export const DISCOUNT_PERCENT_AT_OR_ABOVE_THRESHOLD: Readonly<Record<Rarity, number>> = Object.freeze({
  0: 50.0,
  5: 30.0,
  10: 15.0,
  15: 5.0,
});

const DISCOUNT_PERCENT_PRECISION_FACTOR = 10;
const PERCENT_DENOMINATOR_IN_TENTHS = 100 * DISCOUNT_PERCENT_PRECISION_FACTOR;

export type RandomIntBelow = (exclusiveUpperBound: number) => number;

export class DiscountCalculationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DiscountCalculationError";
  }
}

export class RarityRollError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RarityRollError";
  }
}

export interface DiscountResult {
  readonly rarity: Rarity;
  readonly discountPercent: number;
  readonly rawDiscountAmount: number;
  readonly discountAmount: number;
  readonly totalBeforeDiscount: number;
  readonly totalFinal: number;
}

const UINT32_RANGE = 0x1_0000_0000;

export const cryptoRandomIntBelow: RandomIntBelow = (exclusiveUpperBound) => {
  if (!Number.isInteger(exclusiveUpperBound) || exclusiveUpperBound < 1 || exclusiveUpperBound > UINT32_RANGE) {
    throw new RarityRollError("batas atas random tidak valid");
  }
  const rejectionThreshold = UINT32_RANGE - (UINT32_RANGE % exclusiveUpperBound);
  const randomBuffer = new Uint32Array(1);
  for (;;) {
    globalThis.crypto.getRandomValues(randomBuffer);
    const candidate = randomBuffer[0] ?? 0;
    if (candidate < rejectionThreshold) {
      return candidate % exclusiveUpperBound;
    }
  }
};

export function isRarity(value: unknown): value is Rarity {
  return typeof value === "number" && (RARITY_VALUES as readonly number[]).includes(value);
}

export function rarityFromRoll(roll: number): Rarity {
  if (!Number.isInteger(roll) || roll < 0 || roll >= ROLL_RANGE_SIZE) {
    throw new RarityRollError(`hasil roll di luar rentang: ${String(roll)}`);
  }
  const matchedBand = RARITY_ROLL_BANDS.find((band) => roll < band.rollUpperBoundExclusive);
  if (matchedBand === undefined) {
    throw new RarityRollError(`hasil roll tidak punya band rarity: ${String(roll)}`);
  }
  return matchedBand.rarity;
}

export function reroll(randomIntBelow: RandomIntBelow = cryptoRandomIntBelow): Rarity {
  return rarityFromRoll(randomIntBelow(ROLL_RANGE_SIZE));
}

export function selectDiscountTable(totalBeforeDiscount: number): Readonly<Record<Rarity, number>> {
  return totalBeforeDiscount < DISCOUNT_THRESHOLD
    ? DISCOUNT_PERCENT_BELOW_THRESHOLD
    : DISCOUNT_PERCENT_AT_OR_ABOVE_THRESHOLD;
}

export function calculateDiscount(totalBeforeDiscount: number, rarity: number): DiscountResult {
  if (!Number.isSafeInteger(totalBeforeDiscount) || totalBeforeDiscount <= 0) {
    throw new DiscountCalculationError("total_before_discount wajib integer positif");
  }
  if (!isRarity(rarity)) {
    throw new DiscountCalculationError(`rarity tidak dikenal: ${String(rarity)}`);
  }
  const discountPercent = selectDiscountTable(totalBeforeDiscount)[rarity];
  const discountPercentInTenths = Math.round(discountPercent * DISCOUNT_PERCENT_PRECISION_FACTOR);
  const rawDiscountAmount = Math.floor(
    (totalBeforeDiscount * discountPercentInTenths + PERCENT_DENOMINATOR_IN_TENTHS / 2) /
      PERCENT_DENOMINATOR_IN_TENTHS,
  );
  const discountAmount = Math.floor(rawDiscountAmount / DISCOUNT_ROUNDING_UNIT_RUPIAH) * DISCOUNT_ROUNDING_UNIT_RUPIAH;
  const totalFinal = totalBeforeDiscount - discountAmount;
  if (!Number.isSafeInteger(totalFinal) || totalFinal < 0 || totalFinal > totalBeforeDiscount) {
    throw new DiscountCalculationError("total_final di luar batas valid");
  }
  return { rarity, discountPercent, rawDiscountAmount, discountAmount, totalBeforeDiscount, totalFinal };
}
