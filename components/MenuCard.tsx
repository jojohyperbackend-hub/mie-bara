"use client";

import {
  BUNDLE_CONTENTS,
  BUNDLE_SKU,
  bundleNormalPrice,
  formatRupiah,
  MAX_BUNDLE_PER_CUSTOMER,
  MAX_QTY_PER_ITEM,
  type MenuGroupDefinition,
  type MenuItemDefinition,
  type MenuPriceMap,
} from "../lib/menu";

export interface BundleAvailability {
  readonly remaining: number | null;
  readonly waitSeconds: number;
}

interface MenuCardProps {
  readonly group: MenuGroupDefinition;
  readonly quantitiesBySku: Readonly<Record<string, number>>;
  readonly orderLimitReached: boolean;
  readonly bundleAvailability: BundleAvailability;
  readonly stockAllowance: Readonly<Record<string, number | null>>;
  readonly menuPrices: MenuPriceMap | null;
  readonly onQuantityChange: (sku: string, nextQuantity: number) => void;
}

interface StepperButtonProps {
  readonly label: string;
  readonly symbol: "minus" | "plus";
  readonly disabled: boolean;
  readonly onPress: () => void;
}

function StepperButton({ label, symbol, disabled, onPress }: StepperButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onPress}
      className="tekan-fisik group relative flex h-11 w-11 cursor-pointer items-center justify-center rounded-full disabled:cursor-not-allowed"
    >
      <span
        aria-hidden="true"
        className="flex h-8 w-8 items-center justify-center rounded-full bg-arang text-asap transition-colors duration-mikro group-active:bg-bara group-disabled:bg-nonaktif group-disabled:text-arang"
      >
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" focusable="false">
          <path d="M2 7h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          {symbol === "plus" ? (
            <path d="M7 2v10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          ) : null}
        </svg>
      </span>
    </button>
  );
}

interface MenuRowProps {
  readonly item: MenuItemDefinition;
  readonly displayName: string;
  readonly quantity: number;
  readonly stockNote: string | null;
  readonly unitPrice: number | null;
  readonly normalPrice: number | null;
  readonly addDisabled: boolean;
  readonly onQuantityChange: (sku: string, nextQuantity: number) => void;
}

function MenuRow({ item, displayName, quantity, stockNote, unitPrice, normalPrice, addDisabled, onQuantityChange }: MenuRowProps) {
  const showNormalPrice = unitPrice !== null && normalPrice !== null && normalPrice > unitPrice;
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        {item.variant === null ? null : <p className="text-sm font-medium text-teks-sekunder">{item.variant}</p>}
        <p className="flex items-baseline gap-2">
          {unitPrice === null ? (
            <span className="text-sm font-medium text-teks-sekunder">Memuat harga…</span>
          ) : (
            <span className="angka-tabular text-lg font-semibold text-arang">{formatRupiah(unitPrice)}</span>
          )}
          {showNormalPrice ? (
            <span className="angka-tabular text-sm text-teks-sekunder line-through">{formatRupiah(normalPrice)}</span>
          ) : null}
        </p>
        {stockNote === null ? null : (
          <p
            className={`mt-1 inline-flex rounded-full px-2 text-xs font-semibold ${
              stockNote === "Habis" ? "border border-abu/40 text-teks-sekunder" : "bg-arang text-mihun"
            }`}
          >
            {stockNote}
          </p>
        )}
      </div>
      <div className="flex items-center" role="group" aria-label={`Jumlah ${displayName}`}>
        <StepperButton
          label={`Kurangi ${displayName}`}
          symbol="minus"
          disabled={quantity === 0}
          onPress={() => {
            onQuantityChange(item.sku, quantity - 1);
          }}
        />
        <output aria-live="polite" aria-label={`${quantity} porsi ${displayName}`} className="angka-tabular w-8 text-center text-lg font-semibold">
          <span key={quantity} className="qty-denyut inline-block">
            {quantity}
          </span>
        </output>
        <StepperButton
          label={`Tambah ${displayName}`}
          symbol="plus"
          disabled={addDisabled}
          onPress={() => {
            onQuantityChange(item.sku, quantity + 1);
          }}
        />
      </div>
    </div>
  );
}

function describeStockNote(allowance: number | null, quantity: number): string | null {
  if (allowance === null) {
    return null;
  }
  if (allowance <= 0 && quantity === 0) {
    return "Habis";
  }
  if (quantity >= allowance) {
    return "Stok tinggal segini";
  }
  return allowance <= LOW_STOCK_THRESHOLD ? `Sisa ${allowance}` : null;
}

function describeBundleAvailability(availability: BundleAvailability): { readonly text: string; readonly blocked: boolean } {
  if (availability.waitSeconds > 0) {
    const minutes = Math.floor(availability.waitSeconds / 60);
    const seconds = String(availability.waitSeconds % 60).padStart(2, "0");
    return { text: `Nama ini baru beli paket. Bisa lagi dalam ${minutes}:${seconds}`, blocked: true };
  }
  if (availability.remaining === null) {
    return { text: "Mengecek stok…", blocked: false };
  }
  if (availability.remaining <= 0) {
    return { text: "Stok paket habis", blocked: true };
  }
  return { text: `Sisa ${availability.remaining} paket`, blocked: false };
}

const LOW_STOCK_THRESHOLD = 5;

export function MenuCard({
  group,
  quantitiesBySku,
  orderLimitReached,
  bundleAvailability,
  stockAllowance,
  menuPrices,
  onQuantityChange,
}: MenuCardProps) {
  const groupQuantity = group.items.reduce((sum, item) => sum + (quantitiesBySku[item.sku] ?? 0), 0);
  const isSelected = groupQuantity > 0;
  const isBundleGroup = group.items.some((item) => item.kind === "paket");
  const bundleState = describeBundleAvailability({
    ...bundleAvailability,
    remaining: stockAllowance[BUNDLE_SKU] ?? bundleAvailability.remaining,
  });
  const headingId = `menu-${group.items[0]?.sku ?? group.name}`;

  return (
    <article
      aria-labelledby={headingId}
      className={`flex h-full flex-col gap-4 rounded-kartu border bg-asap p-4 transition-[border-color,box-shadow] duration-mikro ease-out lg:p-5 ${
        isSelected
          ? "border-bara shadow-kartu-aktif ring-1 ring-bara"
          : isBundleGroup
            ? "border-mihun/70 hover:border-bara/40"
            : "border-abu/15 hover:border-bara/30 hover:shadow-kartu-aktif"
      }`}
    >
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={headingId} className="text-lg font-semibold text-arang">
            {group.name}
          </h2>
          {isBundleGroup ? <p className="mt-1 text-sm font-medium text-arang">{BUNDLE_CONTENTS}</p> : null}
          <p className="mt-1 text-sm text-teks-sekunder">{group.tagline}</p>
        </div>
        {isSelected ? (
          <span className="shrink-0 rounded-full bg-bara px-3 py-1 text-xs font-semibold text-asap">{groupQuantity} dipilih</span>
        ) : null}
      </header>
      {isBundleGroup ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span
            className={`rounded-full px-3 py-1 font-medium ${
              bundleState.blocked ? "border border-abu/40 text-teks-sekunder" : "bg-arang text-mihun"
            }`}
          >
            {bundleState.text}
          </span>
          <span className="text-teks-sekunder">Tidak ikut potongan acak</span>
        </div>
      ) : null}
      <div className="mt-auto flex flex-col gap-3">
        {group.items.map((item) => {
          const quantity = quantitiesBySku[item.sku] ?? 0;
          const itemLimit = item.kind === "paket" ? MAX_BUNDLE_PER_CUSTOMER : MAX_QTY_PER_ITEM;
          const bundleBlocked = item.kind === "paket" && bundleState.blocked;
          const allowance = stockAllowance[item.sku] ?? null;
          const stockBlocked = allowance !== null && quantity >= allowance;
          return (
            <MenuRow
              key={item.sku}
              item={item}
              displayName={item.variant === null ? item.name : `${item.name} ${item.variant}`}
              quantity={quantity}
              stockNote={item.kind === "paket" ? null : describeStockNote(allowance, quantity)}
              unitPrice={menuPrices === null ? null : (menuPrices[item.name] ?? null)}
              normalPrice={item.kind === "paket" && menuPrices !== null ? bundleNormalPrice(menuPrices) : null}
              addDisabled={quantity >= itemLimit || orderLimitReached || bundleBlocked || stockBlocked || menuPrices === null}
              onQuantityChange={onQuantityChange}
            />
          );
        })}
      </div>
    </article>
  );
}
