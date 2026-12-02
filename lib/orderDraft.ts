import { useSyncExternalStore } from "react";
import {
  BUNDLE_SKU,
  MAX_BUNDLE_PER_CUSTOMER,
  findMenuItemBySku,
  MAX_QTY_PER_ITEM,
  MAX_TOTAL_QTY_PER_ORDER,
  MENU_ITEMS,
  type OrderLineItem,
  type PaymentMethod,
  type MenuPriceMap,
} from "./menu";

export interface CheckoutReceipt {
  readonly id: string;
  readonly queueCode: string;
  readonly rarity: number;
  readonly discountPercent: number;
  readonly totalBeforeDiscount: number;
  readonly totalFinal: number;
  readonly qrImageUrl: string;
  readonly paymentMethod: PaymentMethod;
  readonly bundleQty: number;
  readonly username: string;
  readonly lineItems: readonly OrderLineItem[];
}

export interface OrderDraftState {
  readonly username: string;
  readonly quantitiesBySku: Readonly<Record<string, number>>;
  readonly idempotencyKey: string | null;
  readonly paymentMethod: PaymentMethod;
  readonly lastCheckout: CheckoutReceipt | null;
  readonly menuPrices: MenuPriceMap | null;
}

const INITIAL_ORDER_DRAFT_STATE: OrderDraftState = Object.freeze({
  username: "",
  quantitiesBySku: Object.freeze({}),
  idempotencyKey: null,
  paymentMethod: "dana",
  lastCheckout: null,
  menuPrices: null,
});

let currentState: OrderDraftState = INITIAL_ORDER_DRAFT_STATE;
const stateListeners = new Set<() => void>();

function publishState(nextState: OrderDraftState): void {
  currentState = nextState;
  stateListeners.forEach((listener) => {
    listener();
  });
}

function subscribeToState(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

function readState(): OrderDraftState {
  return currentState;
}

function readServerState(): OrderDraftState {
  return INITIAL_ORDER_DRAFT_STATE;
}

export function computeTotalQty(quantitiesBySku: Readonly<Record<string, number>>): number {
  return Object.values(quantitiesBySku).reduce((sum, quantity) => sum + quantity, 0);
}

export function clampQuantity(requestedQuantity: number): number {
  if (!Number.isFinite(requestedQuantity)) {
    return 0;
  }
  return Math.min(MAX_QTY_PER_ITEM, Math.max(0, Math.trunc(requestedQuantity)));
}

export const orderDraftActions = Object.freeze({
  setUsername(username: string): void {
    publishState({ ...currentState, username, idempotencyKey: null });
  },
  setQuantity(sku: string, requestedQuantity: number): void {
    if (findMenuItemBySku(sku) === undefined) {
      return;
    }
    const otherQuantitiesTotal = computeTotalQty(currentState.quantitiesBySku) - (currentState.quantitiesBySku[sku] ?? 0);
    const allowedByOrderLimit = Math.max(0, MAX_TOTAL_QTY_PER_ORDER - otherQuantitiesTotal);
    const allowedByItemLimit = sku === BUNDLE_SKU ? MAX_BUNDLE_PER_CUSTOMER : Number.POSITIVE_INFINITY;
    const nextQuantity = Math.min(clampQuantity(requestedQuantity), allowedByOrderLimit, allowedByItemLimit);
    const remainingQuantities = Object.fromEntries(
      Object.entries(currentState.quantitiesBySku).filter(([existingSku]) => existingSku !== sku),
    );
    const quantitiesBySku = nextQuantity === 0 ? remainingQuantities : { ...remainingQuantities, [sku]: nextQuantity };
    publishState({ ...currentState, quantitiesBySku, idempotencyKey: null });
  },
  setMenuPrices(menuPrices: MenuPriceMap): void {
    publishState({ ...currentState, menuPrices });
  },
  setPaymentMethod(paymentMethod: PaymentMethod): void {
    publishState({ ...currentState, paymentMethod, idempotencyKey: null });
  },
  ensureIdempotencyKey(): string {
    if (currentState.idempotencyKey !== null) {
      return currentState.idempotencyKey;
    }
    const idempotencyKey = globalThis.crypto.randomUUID();
    publishState({ ...currentState, idempotencyKey });
    return idempotencyKey;
  },
  completeCheckout(receipt: CheckoutReceipt): void {
    publishState({ ...INITIAL_ORDER_DRAFT_STATE, lastCheckout: receipt, menuPrices: currentState.menuPrices });
  },
  startNewOrder(): void {
    publishState({ ...INITIAL_ORDER_DRAFT_STATE, menuPrices: currentState.menuPrices });
  },
});

export type CheckoutResponseFields = Omit<CheckoutReceipt, "username" | "lineItems">;

function readNumberField(record: Record<string, unknown>, fieldName: string): number | null {
  const value = record[fieldName];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readStringField(record: Record<string, unknown>, fieldName: string): string | null {
  const value = record[fieldName];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function parseCheckoutResponse(payload: unknown): CheckoutResponseFields | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return null;
  }
  const record = payload as Record<string, unknown>;
  const id = readStringField(record, "id");
  const queueCode = readStringField(record, "queue_code");
  const qrImageUrl = readStringField(record, "qr_image_url");
  const rarity = readNumberField(record, "rarity");
  const discountPercent = readNumberField(record, "discount_percent");
  const totalBeforeDiscount = readNumberField(record, "total_before_discount");
  const totalFinal = readNumberField(record, "total_final");
  const bundleQty = readNumberField(record, "bundle_qty") ?? 0;
  const rawPaymentMethod = record.payment_method;
  const paymentMethod: PaymentMethod | null =
    rawPaymentMethod === "dana" || rawPaymentMethod === "tunai" ? rawPaymentMethod : null;
  if (
    id === null ||
    queueCode === null ||
    qrImageUrl === null ||
    !qrImageUrl.startsWith("/") ||
    rarity === null ||
    discountPercent === null ||
    totalBeforeDiscount === null ||
    totalFinal === null ||
    paymentMethod === null
  ) {
    return null;
  }
  return { id, queueCode, qrImageUrl, rarity, discountPercent, totalBeforeDiscount, totalFinal, paymentMethod, bundleQty };
}

export interface ApiErrorDetails {
  readonly code: string;
  readonly message: string;
}

export function parseApiError(payload: unknown): ApiErrorDetails | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  const errorValue = (payload as { readonly error?: unknown }).error;
  if (typeof errorValue !== "object" || errorValue === null) {
    return null;
  }
  const code = (errorValue as { readonly code?: unknown }).code;
  const message = (errorValue as { readonly message?: unknown }).message;
  return typeof code === "string" && typeof message === "string" ? { code, message } : null;
}

export function useOrderDraft(): OrderDraftState {
  return useSyncExternalStore(subscribeToState, readState, readServerState);
}

export function selectLineItems(state: OrderDraftState): readonly OrderLineItem[] {
  return MENU_ITEMS.flatMap((menuItem) => {
    const quantity = state.quantitiesBySku[menuItem.sku] ?? 0;
    return quantity > 0 ? [{ name: menuItem.name, variant: menuItem.variant, qty: quantity }] : [];
  });
}

export function selectSubtotal(state: OrderDraftState): number | null {
  const { menuPrices } = state;
  if (menuPrices === null) {
    return null;
  }
  return MENU_ITEMS.reduce((sum, menuItem) => sum + (menuPrices[menuItem.name] ?? 0) * (state.quantitiesBySku[menuItem.sku] ?? 0), 0);
}
