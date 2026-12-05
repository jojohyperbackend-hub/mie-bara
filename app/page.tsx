"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { EventWorld } from "../components/world/EventWorld";
import { fetchMenuStatus, MENU_STATUS_TIMEOUT_MS } from "../lib/menuStatus";
import { orderDraftActions, useOrderDraft } from "../lib/orderDraft";

interface StoreState {
  readonly open: boolean;
  readonly closedMessage: string | null;
}

export default function EventEntryPage() {
  const router = useRouter();
  const draft = useOrderDraft();
  const [store, setStore] = useState<StoreState>({ open: true, closedMessage: null });

  useEffect(() => {
    const requestController = new AbortController();
    const timeoutHandle = setTimeout(() => {
      requestController.abort();
    }, MENU_STATUS_TIMEOUT_MS);
    fetchMenuStatus("", requestController.signal)
      .then((snapshot) => {
        if (snapshot !== null) {
          setStore({ open: snapshot.storeOpen, closedMessage: snapshot.storeOpen ? null : snapshot.storeClosedMessage });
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
  }, []);

  useEffect(() => {
    router.prefetch("/menu");
  }, [router]);

  return (
    <main className="flex flex-1 flex-col pb-[max(1rem,env(safe-area-inset-bottom))] pt-2">
      <h1 className="sr-only">Mie Bara, datangi stand untuk pesan</h1>
      {draft.lastCheckout === null ? null : (
        <div className="mb-3 flex items-center justify-between gap-3 rounded-kartu border border-abu/20 bg-permukaan px-4 py-2">
          <p className="min-w-0 text-sm text-arang">
            Pesanan <span className="angka-tabular font-semibold">#{draft.lastCheckout.queueCode}</span> masih tersimpan.
          </p>
          <button
            type="button"
            onClick={() => {
              router.push("/checkout");
            }}
            className="tekan-fisik h-11 shrink-0 cursor-pointer rounded-tombol bg-arang px-4 text-sm font-semibold text-asap hover:bg-bara"
          >
            Lihat pesanan
          </button>
        </div>
      )}
      <EventWorld
        storeOpen={store.open}
        closedMessage={store.closedMessage}
        initialName={draft.username}
        onSubmitName={(username) => {
          orderDraftActions.setUsername(username);
          router.push("/menu");
        }}
      />
    </main>
  );
}
