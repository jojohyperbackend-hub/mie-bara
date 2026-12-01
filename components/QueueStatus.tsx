"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

const POLL_INTERVAL_MS = 10_000;
export const OPEN_QUEUE_STATUS_EVENT = "quickorder:buka-status-antrian";

export function requestQueueStatusPopup(): void {
  window.dispatchEvent(new Event(OPEN_QUEUE_STATUS_EVENT));
}
const REQUEST_TIMEOUT_MS = 8_000;

type QueueOrderStatus = "menunggu_bayar" | "dikonfirmasi" | "selesai" | "dibatalkan" | "direfund";

interface QueueSnapshot {
  readonly status: QueueOrderStatus;
  readonly queueCode: string;
  readonly ordersAhead: number;
}

const ACTIVE_STATUSES: ReadonlySet<QueueOrderStatus> = new Set(["menunggu_bayar", "dikonfirmasi"]);

const STATUS_TITLES: Readonly<Record<QueueOrderStatus, string>> = {
  menunggu_bayar: "Menunggu kasir cek pembayaran",
  dikonfirmasi: "Pembayaran diterima, mie sedang dimasak",
  selesai: "Pesananmu sudah siap",
  dibatalkan: "Pesanan dibatalkan kasir",
  direfund: "Pembayaran dikembalikan",
};

const CLOSED_CHIP_LABELS: Readonly<Record<QueueOrderStatus, string>> = {
  menunggu_bayar: "",
  dikonfirmasi: "",
  selesai: "siap diambil",
  dibatalkan: "dibatalkan",
  direfund: "direfund",
};

const PROGRESS_STEPS: readonly { readonly key: QueueOrderStatus; readonly label: string }[] = [
  { key: "menunggu_bayar", label: "Bayar" },
  { key: "dikonfirmasi", label: "Dimasak" },
  { key: "selesai", label: "Siap" },
];

function isQueueOrderStatus(value: unknown): value is QueueOrderStatus {
  return (
    value === "menunggu_bayar" ||
    value === "dikonfirmasi" ||
    value === "selesai" ||
    value === "dibatalkan" ||
    value === "direfund"
  );
}

export function parseQueueSnapshot(payload: unknown): QueueSnapshot | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  const record = payload as { readonly status?: unknown; readonly queue_code?: unknown; readonly antrian_di_depan?: unknown };
  if (
    !isQueueOrderStatus(record.status) ||
    typeof record.queue_code !== "string" ||
    record.queue_code.length === 0 ||
    typeof record.antrian_di_depan !== "number" ||
    !Number.isInteger(record.antrian_di_depan) ||
    record.antrian_di_depan < 0
  ) {
    return null;
  }
  return { status: record.status, queueCode: record.queue_code, ordersAhead: record.antrian_di_depan };
}

export function describeQueuePosition(snapshot: QueueSnapshot): string {
  if (snapshot.status === "selesai") {
    return "Ambil pesananmu di kasir sekarang.";
  }
  if (snapshot.status === "dibatalkan") {
    return "Pesanan ini tidak diproses. Tanya kasir kalau ada yang keliru.";
  }
  if (snapshot.status === "direfund") {
    return "Uangmu sudah dikembalikan kasir.";
  }
  if (snapshot.ordersAhead === 0) {
    return "Kamu antrian berikutnya. Tidak ada pesanan di depanmu.";
  }
  return `Ada ${snapshot.ordersAhead} pesanan di depanmu.`;
}

function progressIndex(status: QueueOrderStatus): number {
  return PROGRESS_STEPS.findIndex((step) => step.key === status);
}

export function QueueStatusButton() {
  const pathname = usePathname();
  const [snapshot, setSnapshot] = useState<QueueSnapshot | null>(null);
  const [open, setOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const previousStatusRef = useRef<QueueOrderStatus | null>(null);
  const stoppedRef = useRef(false);
  const openAfterPollRef = useRef(false);

  const pollOnce = useCallback(async (signal: AbortSignal): Promise<void> => {
    const requestController = new AbortController();
    const abortRequest = (): void => {
      requestController.abort();
    };
    signal.addEventListener("abort", abortRequest);
    const timeoutHandle = setTimeout(abortRequest, REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch("/api/orders/saya", {
        cache: "no-store",
        credentials: "same-origin",
        signal: requestController.signal,
      });
      if (response.status === 404) {
        setSnapshot(null);
        stoppedRef.current = true;
        return;
      }
      if (!response.ok) {
        return;
      }
      const nextSnapshot = parseQueueSnapshot(await response.json());
      if (nextSnapshot === null) {
        return;
      }
      const previousStatus = previousStatusRef.current;
      previousStatusRef.current = nextSnapshot.status;
      setSnapshot(nextSnapshot);
      if (openAfterPollRef.current || (previousStatus !== null && previousStatus !== nextSnapshot.status)) {
        openAfterPollRef.current = false;
        setOpen(true);
      }
      stoppedRef.current = !ACTIVE_STATUSES.has(nextSnapshot.status);
    } catch {
      return;
    } finally {
      clearTimeout(timeoutHandle);
      signal.removeEventListener("abort", abortRequest);
    }
  }, []);

  useEffect(() => {
    stoppedRef.current = false;
    const controller = new AbortController();
    void pollOnce(controller.signal);
    const intervalHandle = setInterval(() => {
      if (document.visibilityState === "visible" && !stoppedRef.current) {
        void pollOnce(controller.signal);
      }
    }, POLL_INTERVAL_MS);
    const handleVisibilityChange = (): void => {
      if (document.visibilityState === "visible" && !stoppedRef.current) {
        void pollOnce(controller.signal);
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    const handleOpenRequest = (): void => {
      openAfterPollRef.current = true;
      stoppedRef.current = false;
      void pollOnce(controller.signal);
    };
    window.addEventListener(OPEN_QUEUE_STATUS_EVENT, handleOpenRequest);
    return () => {
      controller.abort();
      clearInterval(intervalHandle);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener(OPEN_QUEUE_STATUS_EVENT, handleOpenRequest);
    };
  }, [pathname, pollOnce]);

  useEffect(() => {
    const dialogElement = dialogRef.current;
    if (dialogElement === null) {
      return;
    }
    if (open && !dialogElement.open) {
      dialogElement.showModal();
    }
    if (!open && dialogElement.open) {
      dialogElement.close();
    }
  }, [open, snapshot]);

  if (snapshot === null) {
    return null;
  }

  const active = ACTIVE_STATUSES.has(snapshot.status);
  const currentStep = progressIndex(snapshot.status);
  const chipLabel = active
    ? snapshot.ordersAhead === 0
      ? "berikutnya"
      : `ke-${snapshot.ordersAhead + 1}`
    : CLOSED_CHIP_LABELS[snapshot.status];

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
        aria-haspopup="dialog"
        aria-label={`Lihat status pesanan, nomor antrian ${snapshot.queueCode}`}
        className={`tekan-fisik ml-auto flex h-11 cursor-pointer items-center gap-2 rounded-full border px-3 text-sm font-semibold ${
          snapshot.status === "selesai" ? "border-bara bg-bara text-asap" : "border-garis bg-permukaan text-teks-utama hover:border-bara"
        }`}
      >
        <span
          aria-hidden="true"
          className={`h-2 w-2 rounded-full ${active ? "status-berdenyut bg-api" : snapshot.status === "selesai" ? "bg-asap" : "bg-abu"}`}
        />
        <span className="angka-tabular">Antrian #{snapshot.queueCode}</span>
        <span className={snapshot.status === "selesai" ? "text-asap" : "text-teks-sekunder"}>· {chipLabel}</span>
      </button>

      <dialog
        ref={dialogRef}
        aria-labelledby="status-antrian-judul"
        aria-describedby="status-antrian-posisi"
        onClose={() => {
          setOpen(false);
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            setOpen(false);
          }
        }}
        className="m-auto w-[calc(100%-2rem)] max-w-[360px] rounded-lebar bg-permukaan p-0 text-teks-utama shadow-modal backdrop:bg-arang/60"
      >
        {open ? (
          <div className="flex flex-col gap-5 p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-semibold tracking-[0.08em] text-teks-sekunder uppercase">Nomor antrian</p>
                <p id="status-antrian-judul" className="angka-tabular font-display text-5xl leading-none font-black text-bara">
                  #{snapshot.queueCode}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                }}
                aria-label="Tutup status pesanan"
                className="tekan-fisik -mt-1 -mr-2 flex h-11 w-11 cursor-pointer items-center justify-center rounded-full text-teks-sekunder hover:bg-arang/5 hover:text-teks-utama"
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
                  <path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </button>
            </div>

            <div className="flex flex-col gap-1">
              <p className="text-base font-semibold">{STATUS_TITLES[snapshot.status]}</p>
              <p id="status-antrian-posisi" aria-live="polite" className="text-sm text-teks-sekunder">
                {describeQueuePosition(snapshot)}
              </p>
            </div>

            {active ? (
              <div className="flex items-baseline gap-2 rounded-kartu bg-arang px-4 py-3 text-asap">
                <span className="angka-tabular font-display text-3xl font-bold">
                  {snapshot.ordersAhead === 0 ? "1" : snapshot.ordersAhead + 1}
                </span>
                <span className="text-sm text-asap/80">
                  {snapshot.ordersAhead === 0 ? "kamu paling depan" : "posisimu di antrian"}
                </span>
              </div>
            ) : null}

            {currentStep >= 0 ? (
              <ol aria-label="Tahap pesanan" className="grid grid-cols-3 gap-2">
                {PROGRESS_STEPS.map((step, index) => {
                  const reached = index <= currentStep;
                  return (
                    <li key={step.key} className="flex flex-col gap-1.5" aria-current={index === currentStep ? "step" : undefined}>
                      <span className={`h-1.5 rounded-full ${reached ? "bg-bara" : "bg-nonaktif"}`} />
                      <span className={`text-xs font-semibold ${reached ? "text-teks-utama" : "text-teks-sekunder"}`}>
                        {step.label}
                      </span>
                    </li>
                  );
                })}
              </ol>
            ) : null}

            <p className="text-xs text-teks-sekunder">
              {active ? "Diperbarui otomatis tiap 10 detik." : "Status ini tidak akan berubah lagi."}
            </p>
          </div>
        ) : null}
      </dialog>
    </>
  );
}
