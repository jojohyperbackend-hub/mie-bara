import { parseMenuPriceMap, type MenuPriceMap } from "./menu";

export interface MenuStatusSnapshot {
  readonly bundleRemaining: number;
  readonly bundleWaitSeconds: number;
  readonly menuStock: Readonly<Record<string, number>>;
  readonly menuPrices: MenuPriceMap;
}

export const MENU_STATUS_TIMEOUT_MS = 8_000;

export function parseMenuStatus(payload: unknown): MenuStatusSnapshot | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return null;
  }
  const record = payload as {
    readonly sisa?: unknown;
    readonly tunggu_detik?: unknown;
    readonly stok_menu?: unknown;
    readonly harga_menu?: unknown;
  };
  const menuPrices = parseMenuPriceMap(record.harga_menu);
  if (
    typeof record.sisa !== "number" ||
    typeof record.tunggu_detik !== "number" ||
    record.tunggu_detik < 0 ||
    menuPrices === null ||
    typeof record.stok_menu !== "object" ||
    record.stok_menu === null ||
    Array.isArray(record.stok_menu)
  ) {
    return null;
  }
  return {
    bundleRemaining: record.sisa,
    bundleWaitSeconds: record.tunggu_detik,
    menuStock: Object.fromEntries(
      Object.entries(record.stok_menu).filter(
        (entry): entry is [string, number] => typeof entry[1] === "number" && Number.isInteger(entry[1]) && entry[1] >= 0,
      ),
    ),
    menuPrices,
  };
}

export async function fetchMenuStatus(username: string, signal: AbortSignal): Promise<MenuStatusSnapshot | null> {
  const response = await fetch(`/api/menu/paket?username=${encodeURIComponent(username)}`, { cache: "no-store", signal });
  if (!response.ok) {
    return null;
  }
  return parseMenuStatus(await response.json());
}
