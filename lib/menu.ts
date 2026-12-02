export type MenuItemKind = "reguler" | "paket";

export interface MenuItemDefinition {
  readonly sku: string;
  readonly name: string;
  readonly variant: string | null;
  readonly kind: MenuItemKind;
}

export interface MenuGroupDefinition {
  readonly name: string;
  readonly tagline: string;
  readonly items: readonly MenuItemDefinition[];
}

export interface OrderLineItem {
  readonly name: string;
  readonly variant: string | null;
  readonly qty: number;
}

export const MIN_QTY_PER_ITEM = 1;
export const MAX_QTY_PER_ITEM = 20;
export const MAX_DISTINCT_LINE_ITEMS = 10;
export const MAX_TOTAL_QTY_PER_ORDER = 100;
export const MAX_ORDER_TOTAL_RUPIAH = 5_000_000;
export const MAX_BUNDLE_PER_CUSTOMER = 1;
export const BUNDLE_SKU = "paket-bara";
export const BUNDLE_CONTENTS = "Mie Bara + Es Teh";
export const BUNDLE_COMPONENT_NAMES: readonly string[] = Object.freeze(["Mie Bara", "Es Teh"]);

export type MenuPriceMap = Readonly<Record<string, number>>;

export function bundleNormalPrice(prices: MenuPriceMap): number | null {
  const componentPrices = BUNDLE_COMPONENT_NAMES.map((name) => prices[name]);
  return componentPrices.every((price): price is number => typeof price === "number")
    ? componentPrices.reduce((sum, price) => sum + price, 0)
    : null;
}

export function parseMenuPriceMap(value: unknown): MenuPriceMap | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const entries = Object.entries(value).filter(
    (entry): entry is [string, number] => typeof entry[1] === "number" && Number.isInteger(entry[1]) && entry[1] > 0,
  );
  const prices = Object.fromEntries(entries);
  return MENU_ITEMS.every((item) => typeof prices[item.name] === "number") ? prices : null;
}

export type PaymentMethod = "dana" | "tunai";
export const PAYMENT_METHODS: readonly PaymentMethod[] = Object.freeze(["dana", "tunai"]);

export const MENU_ITEMS: readonly MenuItemDefinition[] = Object.freeze([
  Object.freeze({ sku: BUNDLE_SKU, name: "Paket Bara", variant: null, kind: "paket" }),
  Object.freeze({ sku: "mie-bara", name: "Mie Bara", variant: null, kind: "reguler" }),
  Object.freeze({ sku: "es-teh", name: "Es Teh", variant: null, kind: "reguler" }),
  Object.freeze({ sku: "milk-tea", name: "Milk Tea", variant: null, kind: "reguler" }),
]);

const MENU_GROUP_TAGLINES: Readonly<Record<string, string>> = Object.freeze({
  "Paket Bara": "Mie Bara + Es Teh dalam satu paket. Stok terbatas, satu nama satu paket tiap 3 menit.",
  "Mie Bara": "Mie pedas dibakar di atas bara, gurihnya nempel sampai suapan terakhir.",
  "Es Teh": "Teh manis dingin, penawar paling cepat kalau pedasnya mulai naik.",
  "Milk Tea": "Teh susu lembut buat yang butuh jeda di tengah pedas.",
});

export const MENU_GROUPS: readonly MenuGroupDefinition[] = Object.freeze(
  MENU_ITEMS.reduce<MenuGroupDefinition[]>((groups, item) => {
    const existingGroup = groups.find((group) => group.name === item.name);
    if (existingGroup === undefined) {
      return [...groups, { name: item.name, tagline: MENU_GROUP_TAGLINES[item.name] ?? "", items: [item] }];
    }
    return groups.map((group) =>
      group.name === item.name ? { ...group, items: [...group.items, item] } : group,
    );
  }, []),
);

export function buildMenuItemKey(name: string, variant: string | null): string {
  return `${name}|${variant ?? ""}`;
}

const MENU_ITEMS_BY_KEY: ReadonlyMap<string, MenuItemDefinition> = new Map(
  MENU_ITEMS.map((item) => [buildMenuItemKey(item.name, item.variant), item] as const),
);

const MENU_ITEMS_BY_SKU: ReadonlyMap<string, MenuItemDefinition> = new Map(
  MENU_ITEMS.map((item) => [item.sku, item] as const),
);

export function isBundleItem(item: Pick<MenuItemDefinition, "kind">): boolean {
  return item.kind === "paket";
}

export function findMenuItem(name: string, variant: string | null): MenuItemDefinition | undefined {
  return MENU_ITEMS_BY_KEY.get(buildMenuItemKey(name, variant));
}

export function findMenuItemBySku(sku: string): MenuItemDefinition | undefined {
  return MENU_ITEMS_BY_SKU.get(sku);
}

export function describeMenuItem(item: Pick<MenuItemDefinition, "name" | "variant">): string {
  return item.variant === null ? item.name : `${item.name} ${item.variant}`;
}

function computeFnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export const MENU_CATALOG_VERSION = computeFnv1aHash(
  JSON.stringify(MENU_ITEMS.map((item) => [item.sku, item.name, item.variant, item.kind])),
);

export const USERNAME_MAX_CHARACTERS = 30;

const CONTROL_CHARACTER_PATTERN = /\p{Cc}/u;

export type UsernameValidation =
  | { readonly valid: true; readonly username: string }
  | { readonly valid: false; readonly message: string };

export function countCharacters(value: string): number {
  return Array.from(value).length;
}

export function validateUsername(rawUsername: string): UsernameValidation {
  if (CONTROL_CHARACTER_PATTERN.test(rawUsername)) {
    return { valid: false, message: "Nama tidak boleh berisi karakter kontrol" };
  }
  const normalizedUsername = rawUsername.normalize("NFC").trim();
  if (normalizedUsername === "") {
    return { valid: false, message: "Nama wajib diisi" };
  }
  if (countCharacters(normalizedUsername) > USERNAME_MAX_CHARACTERS) {
    return { valid: false, message: `Nama maksimal ${USERNAME_MAX_CHARACTERS} karakter` };
  }
  return { valid: true, username: normalizedUsername };
}

const RUPIAH_NUMBER_FORMAT = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 });

export function formatRupiah(amount: number): string {
  return `Rp${RUPIAH_NUMBER_FORMAT.format(amount)}`;
}

export const MENU_STOCK_USAGE: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "Paket Bara": Object.freeze(["Paket Bara", "Mie Bara", "Es Teh"]),
  "Mie Bara": Object.freeze(["Mie Bara"]),
  "Es Teh": Object.freeze(["Es Teh"]),
  "Milk Tea": Object.freeze(["Milk Tea"]),
});

export function computeStockAllowance(
  menuStock: Readonly<Record<string, number>> | null,
  quantitiesBySku: Readonly<Record<string, number>>,
): Readonly<Record<string, number | null>> {
  return Object.fromEntries(
    MENU_ITEMS.map((item) => {
      if (menuStock === null) {
        return [item.sku, null] as const;
      }
      const usedBases = MENU_STOCK_USAGE[item.name] ?? [];
      const limits = usedBases.flatMap((baseName) => {
        const baseStock = menuStock[baseName];
        if (baseStock === undefined) {
          return [];
        }
        const takenByOthers = MENU_ITEMS.filter(
          (otherItem) => otherItem.sku !== item.sku && (MENU_STOCK_USAGE[otherItem.name] ?? []).includes(baseName),
        ).reduce((sum, otherItem) => sum + (quantitiesBySku[otherItem.sku] ?? 0), 0);
        return [Math.max(0, baseStock - takenByOthers)];
      });
      return [item.sku, limits.length === 0 ? null : Math.min(...limits)] as const;
    }),
  );
}
