"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { BackButton } from "../../components/BackButton";
import { StoreClosedNotice } from "../../components/StoreClosedNotice";
import { CHECKOUT_PROOF_HEADER } from "../../lib/proofFormat";
import { isProofFresh, prepareCheckoutProof, type SolvedProof } from "../../lib/proofSolver";
import { fetchMenuStatus, MENU_STATUS_TIMEOUT_MS } from "../../lib/menuStatus";
import { CheckoutProgress } from "../../components/CheckoutProgress";
import { NoodleDivider, NoodleLoader } from "../../components/Noodle";
import { BUNDLE_SKU, describeMenuItem, formatRupiah, type PaymentMethod } from "../../lib/menu";
import {
  orderDraftActions,
  parseApiError,
  parseCheckoutResponse,
  selectLineItems,
  selectSubtotal,
  useOrderDraft,
} from "../../lib/orderDraft";

const CHECKOUT_REQUEST_TIMEOUT_MS = 15_000;

const PAYMENT_OPTIONS: readonly {
  readonly value: PaymentMethod;
  readonly label: string;
  readonly description: string;
}[] = [
  { value: "dana", label: "QR DANA", description: "Scan QR di halaman berikutnya, lalu tunggu kasir mengecek." },
  { value: "tunai", label: "Tunai di kasir", description: "Bayar uang cash langsung ke kasir dengan menyebut nomor antrian." },
];
const SUMMARY_ERROR_ID = "ringkasan-galat";

type SubmissionState =
  | { readonly kind: "idle" }
  | { readonly kind: "submitting" }
  | { readonly kind: "failed"; readonly message: string };

function describeFailure(status: number, payload: unknown): string {
  const apiError = parseApiError(payload);
  if (status === 409 && (apiError?.code === "paket_habis" || apiError?.code === "paket_sudah_dibeli" || apiError?.code === "stok_habis" || apiError?.code === "toko_tutup")) {
    return apiError.message;
  }
  if (status === 409 && apiError?.code === "pending_order") {
    return apiError.message;
  }
  if (status === 409) {
    return "Pesananmu masih diproses. Tunggu sebentar lalu tekan lagi, pesananmu tidak akan dobel.";
  }
  if ((status === 400 || status === 429) && apiError !== null) {
    return apiError.message;
  }
  if (status === 403) {
    return "Halaman ini tidak dikenali server. Muat ulang halaman lalu coba lagi.";
  }
  return "Sistem sedang sibuk. Tekan lagi sebentar lagi, pesananmu tidak akan dobel.";
}

function isProofRejection(status: number, payload: unknown): boolean {
  const code = parseApiError(payload)?.code;
  return (status === 400 || status === 409) && (code === "bukti_tidak_valid" || code === "bukti_kedaluwarsa" || code === "bukti_terpakai");
}

async function readJsonSafely(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

export default function SummaryPage() {
  const router = useRouter();
  const draft = useOrderDraft();
  const lineItems = selectLineItems(draft);
  const subtotal = selectSubtotal(draft);
  const hasBundle = (draft.quantitiesBySku[BUNDLE_SKU] ?? 0) > 0;
  const [submission, setSubmission] = useState<SubmissionState>({ kind: "idle" });
  const activeRequestRef = useRef<AbortController | null>(null);
  const isSubmitting = submission.kind === "submitting";
  const isDraftUsable = draft.username !== "" && lineItems.length > 0;
  const hasCompletedCheckout = draft.lastCheckout !== null;

  useEffect(() => {
    if (isDraftUsable || isSubmitting) {
      return;
    }
    router.replace(hasCompletedCheckout ? "/checkout" : draft.username === "" ? "/" : "/menu");
  }, [isDraftUsable, isSubmitting, hasCompletedCheckout, draft.username, router]);

  const proofControllerRef = useRef<AbortController | null>(null);
  const proofPromiseRef = useRef<Promise<SolvedProof | null> | null>(null);

  const startProof = (): Promise<SolvedProof | null> => {
    proofControllerRef.current?.abort();
    const proofController = new AbortController();
    proofControllerRef.current = proofController;
    const proofPromise = prepareCheckoutProof(proofController.signal).catch(() => null);
    proofPromiseRef.current = proofPromise;
    return proofPromise;
  };

  const obtainProof = async (): Promise<SolvedProof | null> => {
    const pendingProof = await (proofPromiseRef.current ?? startProof());
    proofPromiseRef.current = null;
    if (pendingProof !== null && isProofFresh(pendingProof, Math.floor(Date.now() / 1000))) {
      return pendingProof;
    }
    const freshProof = await startProof();
    proofPromiseRef.current = null;
    return freshProof;
  };

  useEffect(() => {
    if (!isDraftUsable) {
      return;
    }
    startProof();
    return () => {
      proofControllerRef.current?.abort();
      proofPromiseRef.current = null;
    };
  }, [isDraftUsable]);

  useEffect(
    () => () => {
      activeRequestRef.current?.abort();
    },
    [],
  );

  const [storeStatus, setStoreStatus] = useState<{ readonly open: boolean; readonly closedMessage: string }>({
    open: true,
    closedMessage: "",
  });
  const draftUsername = draft.username;
  useEffect(() => {
    if (draftUsername === "") {
      return;
    }
    const requestController = new AbortController();
    const timeoutHandle = setTimeout(() => {
      requestController.abort();
    }, MENU_STATUS_TIMEOUT_MS);
    fetchMenuStatus(draftUsername, requestController.signal)
      .then((snapshot) => {
        if (snapshot !== null) {
          orderDraftActions.setMenuPrices(snapshot.menuPrices);
          setStoreStatus({ open: snapshot.storeOpen, closedMessage: snapshot.storeClosedMessage });
        }
      })
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(timeoutHandle);
      });
    return () => {
      clearTimeout(timeoutHandle);
      requestController.abort();
    };
  }, [draftUsername]);

  const submitOrder = async (): Promise<void> => {
    if (isSubmitting || !isDraftUsable) {
      return;
    }
    const idempotencyKey = orderDraftActions.ensureIdempotencyKey();
    const requestController = new AbortController();
    activeRequestRef.current = requestController;
    const timeoutHandle = setTimeout(() => {
      requestController.abort();
    }, CHECKOUT_REQUEST_TIMEOUT_MS);
    setSubmission({ kind: "submitting" });

    try {
      const sendOrder = async (): Promise<Response | null> => {
        const proof = await obtainProof();
        if (proof === null) {
          return null;
        }
        return fetch("/api/orders", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
            [CHECKOUT_PROOF_HEADER]: proof.header,
          },
          body: JSON.stringify({ username: draft.username, menu_items: lineItems, payment_method: draft.paymentMethod }),
          cache: "no-store",
          signal: requestController.signal,
        });
      };
      let response = await sendOrder();
      let payload = response === null ? null : await readJsonSafely(response);
      if (response !== null && isProofRejection(response.status, payload)) {
        response = await sendOrder();
        payload = response === null ? null : await readJsonSafely(response);
      }
      startProof();
      if (response === null) {
        setSubmission({
          kind: "failed",
          message: "Pesanan belum bisa disiapkan. Cek koneksi internet lalu tekan lagi, pesananmu tidak akan dobel.",
        });
        return;
      }
      const checkoutFields = response.ok ? parseCheckoutResponse(payload) : null;
      if (checkoutFields === null) {
        setSubmission({ kind: "failed", message: describeFailure(response.status, payload) });
        return;
      }
      orderDraftActions.completeCheckout({ ...checkoutFields, username: draft.username, lineItems });
      router.replace("/checkout");
    } catch {
      if (activeRequestRef.current === requestController) {
        setSubmission({
          kind: "failed",
          message: "Koneksi terputus atau lambat. Tekan lagi, pesananmu tidak akan dobel.",
        });
      }
    } finally {
      clearTimeout(timeoutHandle);
      if (activeRequestRef.current === requestController) {
        activeRequestRef.current = null;
      }
    }
  };

  if (!isDraftUsable && !isSubmitting) {
    return (
      <main className="flex flex-1 items-center justify-center">
        <NoodleLoader size="halaman" tone="mihun" label="Menyiapkan ringkasan" />
      </main>
    );
  }

  return (
    <main className="langkah-masuk mx-auto flex w-full max-w-alur flex-1 flex-col gap-8 pb-8 pt-4">
      <div className="flex flex-col gap-4">
        <BackButton href="/menu" ariaLabel="Kembali ke menu" disabled={isSubmitting} />
        <CheckoutProgress currentStep="Ringkasan" />
      </div>

      <div className="flex flex-col gap-3">
        <h1 className="font-display text-2xl font-bold text-arang">Cek dulu pesananmu</h1>
        <p className="text-base text-teks-sekunder">
          Atas nama <span className="font-semibold text-arang">{draft.username}</span>.
        </p>
      </div>

      {storeStatus.open ? null : <StoreClosedNotice message={storeStatus.closedMessage} />}

      <section aria-labelledby="daftar-pesanan-judul" className="flex flex-col gap-4">
        <h2 id="daftar-pesanan-judul" className="sr-only">
          Daftar pesanan
        </h2>
        <ul className="flex flex-col gap-3">
          {lineItems.map((lineItem) => {
            const unitPrice = draft.menuPrices?.[lineItem.name] ?? null;
            return (
              <li key={`${lineItem.name}-${lineItem.variant ?? "tunggal"}`} className="flex items-baseline justify-between gap-4">
                <span className="min-w-0 text-base text-arang">
                  {describeMenuItem(lineItem)}
                  <span className="angka-tabular text-teks-sekunder"> x{lineItem.qty}</span>
                </span>
                <span className="angka-tabular shrink-0 text-base text-arang">
                  {unitPrice === null ? "…" : formatRupiah(unitPrice * lineItem.qty)}
                </span>
              </li>
            );
          })}
        </ul>
        <NoodleDivider tone="arang" />
        <div className="flex items-baseline justify-between gap-4">
          <span className="text-base font-semibold text-arang">Total sebelum potongan</span>
          <span className="angka-tabular font-display text-xl font-bold text-arang">
            {subtotal === null ? "Memuat harga…" : formatRupiah(subtotal)}
          </span>
        </div>
        <p className="text-sm text-teks-sekunder">
          Setelah kamu pesan, bara mengundi potongan acak. Total bayar bisa turun dari angka di atas, tidak pernah naik.
          {hasBundle ? " Paket Bara tidak ikut potongan." : ""}
        </p>
      </section>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-3 text-base font-semibold text-arang">Mau bayar pakai apa?</legend>
        {PAYMENT_OPTIONS.map((option) => {
          const isChosen = draft.paymentMethod === option.value;
          return (
            <label
              key={option.value}
              className={`tekan-fisik flex min-h-14 cursor-pointer items-start gap-3 rounded-input border px-4 py-3 transition-colors duration-mikro ${
                isChosen ? "border-bara ring-1 ring-bara" : "border-abu/30 hover:border-bara/40"
              }`}
            >
              <input
                type="radio"
                name="metode-bayar"
                value={option.value}
                checked={isChosen}
                disabled={isSubmitting}
                onChange={() => {
                  orderDraftActions.setPaymentMethod(option.value);
                }}
                className="mt-1 h-4 w-4 shrink-0 accent-[var(--color-bara)]"
              />
              <span className="flex flex-col">
                <span className="text-base font-semibold text-arang">{option.label}</span>
                <span className="text-sm text-teks-sekunder">{option.description}</span>
              </span>
            </label>
          );
        })}
      </fieldset>

      <div className="sticky bottom-0 mt-auto -mx-[clamp(1rem,4vw,2rem)] flex flex-col gap-3 bg-asap px-[clamp(1rem,4vw,2rem)] pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 lg:static lg:mx-0 lg:px-0">
        {submission.kind === "failed" ? (
          <p id={SUMMARY_ERROR_ID} role="alert" className="flex items-start gap-2 text-sm font-medium text-peringatan">
            <svg className="mt-0.5 shrink-0" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
              <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.5" />
              <path d="M8 4.5v4.5M8 11.2v.3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            {submission.message}
          </p>
        ) : null}
        <button
          type="button"
          onClick={() => {
            void submitOrder();
          }}
          disabled={isSubmitting || subtotal === null || !storeStatus.open}
          aria-describedby={submission.kind === "failed" ? SUMMARY_ERROR_ID : undefined}
          className="tekan-fisik tombol-bara-menyala flex h-12 w-full cursor-pointer items-center justify-center gap-3 rounded-tombol bg-bara px-6 text-base font-semibold text-asap hover:bg-bara-gelap disabled:cursor-not-allowed disabled:bg-nonaktif disabled:text-arang"
        >
          {isSubmitting ? (
            <>
              <NoodleLoader size="tombol" tone="arang" />
              Memproses…
            </>
          ) : (
            "Pesan Sekarang"
          )}
        </button>
      </div>
    </main>
  );
}
