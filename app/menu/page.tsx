"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CheckoutProgress } from "../../components/CheckoutProgress";
import { MenuCard, type BundleAvailability } from "../../components/MenuCard";
import { NoodleDivider, NoodleLoader } from "../../components/Noodle";
import {
  BUNDLE_SKU,
  computeStockAllowance,
  formatRupiah,
  MAX_TOTAL_QTY_PER_ORDER,
  MENU_GROUPS,
  MENU_ITEMS,
} from "../../lib/menu";
import { computeTotalQty, orderDraftActions, selectSubtotal, useOrderDraft } from "../../lib/orderDraft";

export default function MenuPage() {
  const router = useRouter();
  const draft = useOrderDraft();
  const hasUsername = draft.username !== "";
  const totalQty = computeTotalQty(draft.quantitiesBySku);
  const subtotal = selectSubtotal(draft);
  const orderLimitReached = totalQty >= MAX_TOTAL_QTY_PER_ORDER;
  const [bundleAvailability, setBundleAvailability] = useState<BundleAvailability>({
    remaining: null,
    waitSeconds: 0,
  });
  const [bundleWaitUntilEpochMs, setBundleWaitUntilEpochMs] = useState(0);
  const [clockEpochMs, setClockEpochMs] = useState(() => Date.now());
  const [menuStock, setMenuStock] = useState<Readonly<Record<string, number>> | null>(null);

  useEffect(() => {
    const requestController = new AbortController();
    const timeoutHandle = setTimeout(() => {
      requestController.abort();
    }, 8_000);
    const loadBundleStatus = async (): Promise<void> => {
      try {
        const response = await fetch(`/api/menu/paket?username=${encodeURIComponent(draft.username)}`, {
          cache: "no-store",
          signal: requestController.signal,
        });
        if (!response.ok) {
          return;
        }
        const payload: unknown = await response.json();
        if (typeof payload !== "object" || payload === null) {
          return;
        }
        const record = payload as { readonly sisa?: unknown; readonly tunggu_detik?: unknown; readonly stok_menu?: unknown };
        if (typeof record.sisa === "number" && typeof record.tunggu_detik === "number" && record.tunggu_detik >= 0) {
          setBundleAvailability({ remaining: record.sisa, waitSeconds: record.tunggu_detik });
          setBundleWaitUntilEpochMs(Date.now() + record.tunggu_detik * 1000);
          setClockEpochMs(Date.now());
        }
        if (typeof record.stok_menu === "object" && record.stok_menu !== null && !Array.isArray(record.stok_menu)) {
          setMenuStock(
            Object.fromEntries(
              Object.entries(record.stok_menu).filter(
                (entry): entry is [string, number] => typeof entry[1] === "number" && Number.isInteger(entry[1]) && entry[1] >= 0,
              ),
            ),
          );
        }
      } catch {
        return;
      } finally {
        clearTimeout(timeoutHandle);
      }
    };
    void loadBundleStatus();
    return () => {
      clearTimeout(timeoutHandle);
      requestController.abort();
    };
  }, [draft.username]);

  const bundleWaitSeconds = Math.max(0, Math.ceil((bundleWaitUntilEpochMs - clockEpochMs) / 1000));
  const liveBundleAvailability: BundleAvailability = { ...bundleAvailability, waitSeconds: bundleWaitSeconds };

  useEffect(() => {
    if (bundleWaitUntilEpochMs <= Date.now()) {
      return;
    }
    const tickHandle = setInterval(() => {
      const nowEpochMs = Date.now();
      setClockEpochMs(nowEpochMs);
      if (nowEpochMs >= bundleWaitUntilEpochMs) {
        clearInterval(tickHandle);
      }
    }, 1_000);
    return () => {
      clearInterval(tickHandle);
    };
  }, [bundleWaitUntilEpochMs]);

  const bundleBlocked =
    bundleWaitSeconds > 0 || (bundleAvailability.remaining !== null && bundleAvailability.remaining <= 0);
  const selectedBundleQty = draft.quantitiesBySku[BUNDLE_SKU] ?? 0;
  const stockAllowance = computeStockAllowance(menuStock, draft.quantitiesBySku);

  useEffect(() => {
    if (menuStock === null) {
      return;
    }
    const overStockItem = MENU_ITEMS.find((item) => {
      const allowance = computeStockAllowance(menuStock, draft.quantitiesBySku)[item.sku] ?? null;
      return allowance !== null && (draft.quantitiesBySku[item.sku] ?? 0) > allowance;
    });
    if (overStockItem !== undefined) {
      const allowance = computeStockAllowance(menuStock, draft.quantitiesBySku)[overStockItem.sku] ?? 0;
      orderDraftActions.setQuantity(overStockItem.sku, allowance);
    }
  }, [menuStock, draft.quantitiesBySku]);

  useEffect(() => {
    if (bundleBlocked && selectedBundleQty > 0) {
      orderDraftActions.setQuantity(BUNDLE_SKU, 0);
    }
  }, [bundleBlocked, selectedBundleQty]);

  useEffect(() => {
    if (!hasUsername) {
      router.replace("/");
    }
  }, [hasUsername, router]);

  if (!hasUsername) {
    return (
      <main className="flex flex-1 items-center justify-center">
        <NoodleLoader size="halaman" tone="mihun" label="Menyiapkan menu" />
      </main>
    );
  }

  return (
    <main className="langkah-masuk flex flex-1 flex-col gap-8 pb-8 pt-4">
      <div className="mx-auto flex w-full max-w-alur flex-col gap-8 lg:max-w-kasir">
        <div className="w-full max-w-alur">
          <CheckoutProgress currentStep="Menu" />
        </div>
        <div className="flex flex-col gap-3">
          <h1 className="font-display text-2xl font-bold text-arang">Mau makan apa, {draft.username}?</h1>
          <p className="max-w-teks text-base text-teks-sekunder">
            Pilih menu dan jumlahnya. Potongan acak dari bara baru diundi setelah kamu pesan.
          </p>
        </div>
      </div>

      <NoodleDivider tone="mihun" />

      <section aria-label="Daftar menu" className="mx-auto w-full max-w-alur lg:max-w-kasir">
        <div className="flex flex-wrap gap-4 md:gap-5">
          {MENU_GROUPS.map((group) => (
            <div key={group.name} className="grow basis-full md:basis-[calc(50%-10px)] lg:basis-[calc(33.333%-14px)]">
              <MenuCard
                group={group}
                quantitiesBySku={draft.quantitiesBySku}
                orderLimitReached={orderLimitReached}
                bundleAvailability={liveBundleAvailability}
                stockAllowance={stockAllowance}
                onQuantityChange={orderDraftActions.setQuantity}
              />
            </div>
          ))}
        </div>
        {orderLimitReached ? (
          <p role="status" className="mt-4 text-sm font-medium text-teks-sekunder">
            Sudah {MAX_TOTAL_QTY_PER_ORDER} porsi, batas maksimal satu pesanan.
          </p>
        ) : null}
      </section>

      <div className="sticky bottom-0 mt-auto -mx-[clamp(1rem,4vw,2rem)] border-t border-abu/20 bg-asap px-[clamp(1rem,4vw,2rem)] pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 lg:static lg:mx-auto lg:w-full lg:max-w-alur lg:border-t-0 lg:px-0">
        <div className="flex items-center justify-between gap-4">
          <div className="flex flex-col">
            <span className="text-sm text-teks-sekunder">{totalQty === 0 ? "Belum ada yang dipilih" : `${totalQty} porsi`}</span>
            <span className="angka-tabular text-lg font-semibold text-arang" aria-live="polite">
              {formatRupiah(subtotal)}
            </span>
          </div>
          <button
            type="button"
            disabled={totalQty === 0}
            onClick={() => {
              router.push("/ringkasan");
            }}
            className="tekan-fisik h-12 shrink-0 cursor-pointer rounded-tombol bg-bara px-6 text-base font-semibold text-asap hover:bg-bara-gelap disabled:cursor-not-allowed disabled:bg-nonaktif disabled:text-arang disabled:hover:bg-nonaktif"
          >
            Lihat ringkasan
          </button>
        </div>
      </div>
    </main>
  );
}
