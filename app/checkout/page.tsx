"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { BackButton } from "../../components/BackButton";
import { CheckoutProgress } from "../../components/CheckoutProgress";
import { NoodleDivider, NoodleLoader } from "../../components/Noodle";
import { QRDisplay } from "../../components/QRDisplay";
import { parseQueueSnapshot, requestQueueStatusPopup } from "../../components/QueueStatus";
import { RaritySpinAnimation } from "../../components/RaritySpinAnimation";
import { describeMenuItem } from "../../lib/menu";
import { orderDraftActions, useOrderDraft } from "../../lib/orderDraft";

type TrackedOrderStatus = "menunggu_bayar" | "dikonfirmasi" | "selesai" | "dibatalkan" | "direfund";

const STATUS_POLL_INTERVAL_MS = 5_000;
const STATUS_REQUEST_TIMEOUT_MS = 4_000;

const STATUS_COPY: Readonly<Record<TrackedOrderStatus, { readonly label: string; readonly detail: string }>> = {
  menunggu_bayar: {
    label: "Menunggu pembayaran dicek",
    detail: "Kasir akan mengecek pembayaranmu. Halaman ini ikut berubah otomatis.",
  },
  dikonfirmasi: {
    label: "Pembayaran diterima",
    detail: "Mie-mu sedang dibakar. Tunggu nomor antrianmu dipanggil.",
  },
  selesai: {
    label: "Pesanan selesai",
    detail: "Selamat makan. Kalau masih lapar, pesan lagi saja.",
  },
  dibatalkan: {
    label: "Pesanan dibatalkan",
    detail: "Kasir membatalkan pesanan ini. Kalau merasa sudah bayar, tunjukkan bukti transfer DANA ke kasir.",
  },
  direfund: {
    label: "Pembayaran dikembalikan",
    detail: "Kasir mengembalikan pembayaranmu lewat DANA. Cek riwayat transaksi DANA-mu.",
  },
};

const STATUS_BADGE_CLASS: Readonly<Record<TrackedOrderStatus, string>> = {
  menunggu_bayar: "bg-abu text-asap",
  dikonfirmasi: "bg-bara text-asap",
  selesai: "bg-arang/70 text-asap",
  dibatalkan: "border border-abu text-arang",
  direfund: "border border-bara text-bara",
};

const TERMINAL_STATUSES: ReadonlySet<TrackedOrderStatus> = new Set(["selesai", "dibatalkan", "direfund"]);

function isTrackedOrderStatus(value: unknown): value is TrackedOrderStatus {
  return (
    value === "menunggu_bayar" ||
    value === "dikonfirmasi" ||
    value === "selesai" ||
    value === "dibatalkan" ||
    value === "direfund"
  );
}

interface LiveOrderState {
  readonly status: TrackedOrderStatus;
  readonly queueCode: string | null;
  readonly ordersAhead: number | null;
}

function useOrderStatusPolling(orderId: string | null): LiveOrderState {
  const [liveState, setLiveState] = useState<LiveOrderState>({ status: "menunggu_bayar", queueCode: null, ordersAhead: null });
  const status = liveState.status;

  useEffect(() => {
    if (orderId === null || TERMINAL_STATUSES.has(status)) {
      return undefined;
    }
    let cancelled = false;
    let activeController: AbortController | null = null;

    const pollOnce = async (): Promise<void> => {
      if (document.visibilityState !== "visible") {
        return;
      }
      activeController?.abort();
      const requestController = new AbortController();
      activeController = requestController;
      const timeoutHandle = setTimeout(() => {
        requestController.abort();
      }, STATUS_REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/status`, {
          cache: "no-store",
          signal: requestController.signal,
        });
        if (!response.ok) {
          return;
        }
        const payload: unknown = await response.json();
        const snapshot = parseQueueSnapshot(payload);
        if (!cancelled && snapshot !== null && isTrackedOrderStatus(snapshot.status)) {
          setLiveState({ status: snapshot.status, queueCode: snapshot.queueCode, ordersAhead: snapshot.ordersAhead });
        }
      } catch {
        return;
      } finally {
        clearTimeout(timeoutHandle);
      }
    };

    void pollOnce();
    const intervalHandle = setInterval(() => {
      void pollOnce();
    }, STATUS_POLL_INTERVAL_MS);
    const handleVisibilityChange = (): void => {
      if (document.visibilityState === "visible") {
        void pollOnce();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      cancelled = true;
      clearInterval(intervalHandle);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      activeController?.abort();
    };
  }, [orderId, status]);

  return liveState;
}

export default function CheckoutResultPage() {
  const router = useRouter();
  const { lastCheckout } = useOrderDraft();
  const [revealComplete, setRevealComplete] = useState(false);
  const liveOrder = useOrderStatusPolling(lastCheckout !== null ? lastCheckout.id : null);
  const orderStatus = liveOrder.status;
  const handleRevealComplete = useCallback(() => {
    setRevealComplete(true);
  }, []);

  useEffect(() => {
    if (lastCheckout === null) {
      router.replace("/");
    }
  }, [lastCheckout, router]);

  const checkoutId = lastCheckout?.id ?? null;
  useEffect(() => {
    if (!revealComplete || checkoutId === null) {
      return;
    }
    const popupShownKey = `quickorder:status-dibuka:${checkoutId}`;
    try {
      if (window.sessionStorage.getItem(popupShownKey) !== null) {
        return;
      }
      window.sessionStorage.setItem(popupShownKey, "1");
    } catch {
      requestQueueStatusPopup();
      return;
    }
    requestQueueStatusPopup();
  }, [revealComplete, checkoutId]);

  if (lastCheckout === null) {
    return (
      <main className="flex flex-1 items-center justify-center">
        <NoodleLoader size="halaman" tone="mihun" label="Membuka halaman pembayaran" />
      </main>
    );
  }

  const statusCopy = STATUS_COPY[orderStatus];
  const liveQueueCode = liveOrder.queueCode ?? lastCheckout.queueCode;
  const queueCodeChanged = liveOrder.queueCode !== null && liveOrder.queueCode !== lastCheckout.queueCode;

  return (
    <main className="langkah-masuk mx-auto flex w-full max-w-alur flex-1 flex-col gap-8 pb-12 pt-4">
      <div className="flex flex-col gap-4">
        <BackButton href="/" ariaLabel="Kembali ke area event, pesananmu tetap tersimpan" />
        <CheckoutProgress currentStep="Bayar" />
      </div>

      <RaritySpinAnimation
        rarity={lastCheckout.rarity}
        discountPercent={lastCheckout.discountPercent}
        totalBeforeDiscount={lastCheckout.totalBeforeDiscount}
        totalFinal={lastCheckout.totalFinal}
        onRevealComplete={handleRevealComplete}
      />

      {revealComplete ? (
        <div className="hasil-muncul flex flex-col gap-8">
          <section aria-labelledby="antrian-judul" className="flex items-center justify-between gap-4 rounded-kartu border border-abu/20 p-4">
            <div className="flex flex-col">
              <h2 id="antrian-judul" className="text-sm font-medium text-teks-sekunder">
                Nomor antrian {lastCheckout.username}
              </h2>
              <p className="angka-tabular font-display text-4xl font-black text-arang" aria-live="polite">
                #{liveQueueCode}
              </p>
              {queueCodeChanged ? (
                <p className="text-xs font-semibold text-bara">Nomor diganti kasir, sebelumnya #{lastCheckout.queueCode}</p>
              ) : null}
              {liveOrder.ordersAhead !== null && !TERMINAL_STATUSES.has(orderStatus) ? (
                <p className="text-sm text-teks-sekunder">
                  {liveOrder.ordersAhead === 0
                    ? "Urutan ke-1, kamu paling depan"
                    : `Urutan ke-${liveOrder.ordersAhead + 1}, ada ${liveOrder.ordersAhead} pesanan di depanmu`}
                </p>
              ) : null}
            </div>
            <div className="flex flex-col items-end gap-2 text-right" aria-live="polite">
              <span
                className={`rounded-full px-3 py-1 text-sm font-medium transition-colors duration-200 ${STATUS_BADGE_CLASS[orderStatus]}`}
              >
                {statusCopy.label}
              </span>
            </div>
          </section>
          <p className="-mt-4 text-sm text-teks-sekunder">{statusCopy.detail}</p>

          <QRDisplay
            qrImageUrl={lastCheckout.qrImageUrl}
            totalFinal={lastCheckout.totalFinal}
            queueCode={liveQueueCode}
            paymentMethod={lastCheckout.paymentMethod}
          />

          <NoodleDivider tone="arang" />

          <section aria-labelledby="isi-pesanan-judul" className="flex flex-col gap-3">
            <h2 id="isi-pesanan-judul" className="text-base font-semibold text-arang">
              Isi pesanan
            </h2>
            <ul className="flex flex-col gap-2 text-base text-arang">
              {lastCheckout.lineItems.map((lineItem) => (
                <li key={`${lineItem.name}-${lineItem.variant ?? "tunggal"}`} className="flex justify-between gap-4">
                  <span>{describeMenuItem(lineItem)}</span>
                  <span className="angka-tabular text-teks-sekunder">x{lineItem.qty}</span>
                </li>
              ))}
            </ul>
          </section>

          <div className="flex flex-col gap-2">
            <button
              type="button"
              disabled={orderStatus === "menunggu_bayar"}
              aria-describedby={orderStatus === "menunggu_bayar" ? "pesan-lagi-bantuan" : undefined}
              onClick={() => {
                orderDraftActions.startNewOrder();
                router.push("/");
              }}
              className="tekan-fisik h-12 w-full cursor-pointer rounded-tombol border-[1.5px] border-bara bg-transparent px-6 text-base font-semibold text-bara hover:bg-bara/10 disabled:cursor-not-allowed disabled:border-transparent disabled:bg-nonaktif disabled:text-arang disabled:hover:bg-nonaktif"
            >
              {orderStatus === "menunggu_bayar" ? "Tunggu validasi kasir" : "Pesan lagi"}
            </button>
            {orderStatus === "menunggu_bayar" ? (
              <p id="pesan-lagi-bantuan" className="text-sm text-teks-sekunder">
                Kamu bisa pesan lagi setelah kasir mengonfirmasi pembayaran pesanan ini.
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </main>
  );
}
