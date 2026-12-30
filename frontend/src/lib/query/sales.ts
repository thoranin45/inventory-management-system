"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import {
  completeFulfillmentInput,
  createChatSalesOrderInput,
  createSalesOrderInput,
  customerListEnvelope,
  deliveryInput,
  fulfillmentHolderEnvelope,
  fulfillmentScanEnvelope,
  orderDetailsInput,
  orderPaidInput,
  packingSlipDataEnvelope,
  salesMutationEnvelope,
  salesOrderDetailEnvelope,
  salesOrderListEnvelope,
  salesReturnEnvelope,
  salesReturnInput,
  scanResolveEnvelope,
  sellableStockEnvelope,
  shippingLabelDataEnvelope,
  shipToInput,
  type CompleteFulfillmentInput,
  type CreateChatSalesOrderInput,
  type CreateSalesOrderInput,
  type CustomerRow,
  type DeliveryInput,
  type FulfillmentHolderResult,
  type FulfillmentScanResult,
  type OrderDetails,
  type OrderPaidInput,
  type PackingSlipData,
  type SalesMutationResult,
  type SalesOrderDetail,
  type SalesOrderListEnvelope,
  type SalesReturnInput,
  type SalesReturnResult,
  type ScanResolve,
  type ShippingLabelData,
  type ShipToInput,
} from "@/lib/api/schemas/sales";
import { productListEnvelope } from "@/lib/api/schemas/products";
import { fulfillmentFailureIsDefinitive, type FailureLike } from "@/lib/workflow/fulfillment-failure";
import type { ProductUnit } from "@/lib/api/schemas/units";
import { queryKeys } from "./keys";

type Query = Record<string, string | number | boolean | undefined | null>;

const RETRY_ONCE_NOT_AUTH = (failureCount: number, error: unknown) => {
  const kind = (error as { kind?: string })?.kind;
  if (kind === "unauthorized" || kind === "forbidden" || kind === "validation" || kind === "conflict") return false;
  return failureCount < 1;
};

/* ---------------- queries ---------------- */

export function useSalesOrders(query: Query) {
  return useQuery<SalesOrderListEnvelope["data"]>({
    queryKey: queryKeys.sales.list(query as Record<string, unknown>),
    queryFn: async ({ signal }) => {
      const env = await bffJson("/api/bff/sales-orders", salesOrderListEnvelope, { query, signal });
      return env.data;
    },
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** `pollMs`: how often to ask again, given the order as last seen (false = only when something changes it here). */
export function useSalesOrder(id: number | string | null, pollMs?: (order: SalesOrderDetail | undefined) => number | false) {
  return useQuery<SalesOrderDetail>({
    queryKey: queryKeys.sales.detail(id ?? "none"),
    enabled: id !== null && id !== undefined,
    queryFn: async ({ signal }) => {
      const env = await bffJson(`/api/bff/sales-orders/${id}`, salesOrderDetailEnvelope, { signal });
      return env.data;
    },
    refetchInterval: pollMs ? (query) => pollMs(query.state.data) : false,
    staleTime: 10_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useCustomerSearch(search: string, enabled = true) {
  const q = search.trim();
  return useQuery<CustomerRow[]>({
    queryKey: queryKeys.customers.list({ search: q }),
    enabled,
    queryFn: async ({ signal }) => {
      const env = await bffJson("/api/bff/customers", customerListEnvelope, {
        query: { page: 1, page_size: 20, search: q || undefined },
        signal,
      });
      return env.data.items;
    },
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** How much of each product an order could reserve now, by product id. A help while typing: confirming counts again. */
export function useSellableStock(productIds: number[]) {
  const ids = Array.from(new Set(productIds.filter((id) => id > 0))).sort((a, b) => a - b);
  return useQuery<Record<number, string>>({
    queryKey: queryKeys.stock.sellable(ids),
    enabled: ids.length > 0,
    queryFn: async ({ signal }) => {
      const env = await bffJson("/api/bff/sales-orders/availability", sellableStockEnvelope, {
        query: { product_ids: ids.slice(0, 100).join(",") },
        signal,
      });
      return Object.fromEntries(env.data.map((row) => [row.product_id, row.available]));
    },
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/* ---------------- mutations ---------------- */

/** Refetch everything a sales-order state change (confirm…ship…complete…return) can move. */
function useSalesInvalidation() {
  const qc = useQueryClient();
  return (id?: number | string) => {
    void qc.invalidateQueries({ queryKey: queryKeys.sales.all });
    if (id !== undefined) void qc.invalidateQueries({ queryKey: queryKeys.sales.detail(id) });
    void qc.invalidateQueries({ queryKey: queryKeys.dashboardSummary });
    void qc.invalidateQueries({ queryKey: queryKeys.attentionSummary });
    void qc.invalidateQueries({ queryKey: queryKeys.recentActivity });
    // ship/return move on-hand + reserved stock → refresh stock + report views.
    void qc.invalidateQueries({ queryKey: queryKeys.stock.all });
    void qc.invalidateQueries({ queryKey: queryKeys.reports.all });
    void qc.invalidateQueries({ queryKey: ["search"] });
  };
}

/** A new draft (null), a draft written again from the start (its id), or a new draft for a chat order (admin). */
export function useSaveSalesOrder(target: number | null | { chatOrder: number }) {
  const invalidate = useSalesInvalidation();
  const qc = useQueryClient();
  const fromChat = target !== null && typeof target !== "number";
  return useMutation<SalesMutationResult, unknown, CreateSalesOrderInput | CreateChatSalesOrderInput>({
    mutationFn: async (input) => {
      const json = (fromChat ? createChatSalesOrderInput : createSalesOrderInput).parse(input);
      const env =
        target === null
          ? await bffJson("/api/bff/sales-orders", salesMutationEnvelope, { method: "POST", json })
          : typeof target === "number"
            ? await bffJson(`/api/bff/sales-orders/${target}`, salesMutationEnvelope, { method: "PUT", json })
            : await bffJson(`/api/bff/chat-orders/${target.chatOrder}/sales-order`, salesMutationEnvelope, { method: "POST", json });
      return env.data;
    },
    retry: false,
    onSuccess: (data) => {
      invalidate(data.sales_order_id);
      if (fromChat) {
        void qc.invalidateQueries({ queryKey: queryKeys.customers.all });
        void qc.invalidateQueries({ queryKey: queryKeys.chatOrders.all });
        void qc.invalidateQueries({ queryKey: queryKeys.attentionBell });
      }
    },
  });
}

/** C1: change who and where an order ships to (admin, until it ships). */
export function useUpdateShipTo() {
  const invalidate = useSalesInvalidation();
  return useMutation<SalesOrderDetail, unknown, { id: number; shipTo: ShipToInput }>({
    mutationFn: async ({ id, shipTo }) => {
      const json = shipToInput.parse(shipTo);
      const env = await bffJson(`/api/bff/sales-orders/${id}/ship-to`, salesOrderDetailEnvelope, { method: "PUT", json });
      return env.data;
    },
    retry: false,
    onSuccess: (data) => invalidate(data.id),
  });
}

/** The customer's PO number, the promised date and our notes (admin). */
export function useUpdateOrderDetails() {
  const invalidate = useSalesInvalidation();
  return useMutation<SalesOrderDetail, unknown, { id: number; details: OrderDetails }>({
    mutationFn: async ({ id, details }) => {
      const json = orderDetailsInput.parse(details);
      return (await bffJson(`/api/bff/sales-orders/${id}/details`, salesOrderDetailEnvelope, { method: "PUT", json })).data;
    },
    retry: false,
    onSuccess: (data) => invalidate(data.id),
  });
}

/** The courier and the tracking number (warehouse too). */
export function useUpdateDelivery() {
  const invalidate = useSalesInvalidation();
  return useMutation<SalesOrderDetail, unknown, { id: number; delivery: DeliveryInput }>({
    mutationFn: async ({ id, delivery }) => {
      const json = deliveryInput.parse(delivery);
      return (await bffJson(`/api/bff/sales-orders/${id}/delivery`, salesOrderDetailEnvelope, { method: "PUT", json })).data;
    },
    retry: false,
    onSuccess: (data) => invalidate(data.id),
  });
}

/** "The customer has paid": a mark on the order, nothing is posted (admin). */
export function useMarkOrderPaid() {
  const invalidate = useSalesInvalidation();
  return useMutation<SalesOrderDetail, unknown, { id: number; paid: OrderPaidInput }>({
    mutationFn: async ({ id, paid }) =>
      (await bffJson(`/api/bff/sales-orders/${id}/paid`, salesOrderDetailEnvelope, { method: "PUT", json: orderPaidInput.parse(paid) })).data,
    retry: false,
    onSuccess: (data) => invalidate(data.id),
  });
}

export function useClearOrderPaid() {
  const invalidate = useSalesInvalidation();
  return useMutation<SalesOrderDetail, unknown, number>({
    mutationFn: async (id) => (await bffJson(`/api/bff/sales-orders/${id}/paid`, salesOrderDetailEnvelope, { method: "DELETE" })).data,
    retry: false,
    onSuccess: (data) => invalidate(data.id),
  });
}

export function useConfirmSalesOrder() {
  const invalidate = useSalesInvalidation();
  return useMutation<SalesMutationResult, unknown, number>({
    mutationFn: async (id) => {
      const env = await bffJson(`/api/bff/sales-orders/${id}/confirm`, salesMutationEnvelope, {
        method: "POST",
      });
      return env.data;
    },
    retry: false,
    onSuccess: (data) => invalidate(data.sales_order_id),
  });
}

export function useCancelSalesOrder() {
  const invalidate = useSalesInvalidation();
  return useMutation<SalesMutationResult, unknown, number>({
    mutationFn: async (id) => {
      // Backend contract: cancel is PUT /sales-orders/{id}/cancel (not POST).
      const env = await bffJson(`/api/bff/sales-orders/${id}/cancel`, salesMutationEnvelope, {
        method: "PUT",
      });
      return env.data;
    },
    retry: false,
    onSuccess: (data) => invalidate(data.sales_order_id),
  });
}

/* ================= Phase 9 — Ship / Complete / Return ================= */

/**
 * POST /sales-orders/{id}/ship — READY_TO_SHIP → SHIPPED. No body.
 * POST /sales-orders/{id}/ship-in-one-step — DRAFT or CONFIRMED → SHIPPED (admin).
 */
export function useShipSalesOrder(action: "ship" | "ship-in-one-step" = "ship") {
  const invalidate = useSalesInvalidation();
  return useMutation<SalesMutationResult, unknown, number>({
    mutationFn: async (id) => {
      const env = await bffJson(`/api/bff/sales-orders/${id}/${action}`, salesMutationEnvelope, { method: "POST" });
      return env.data;
    },
    retry: false,
    onSuccess: (data) => invalidate(data.sales_order_id),
  });
}

/** POST /sales-orders/{id}/complete — admin only, SHIPPED → COMPLETED. No body. */
export function useCompleteSalesOrder() {
  const invalidate = useSalesInvalidation();
  return useMutation<SalesMutationResult, unknown, number>({
    mutationFn: async (id) => {
      const env = await bffJson(`/api/bff/sales-orders/${id}/complete`, salesMutationEnvelope, { method: "POST" });
      return env.data;
    },
    retry: false,
    onSuccess: (data) => invalidate(data.sales_order_id),
  });
}

export interface ReturnArgs {
  id: number;
  input: SalesReturnInput;
  /** V1-H1: one key per return intent — reused verbatim when the SAME return is resubmitted */
  idempotencyKey: string;
}

/**
 * POST /sales-orders/{id}/return — SHIPPED|COMPLETED only. Per-product (no
 * batch id); the order status is NOT changed. V1-H1: the backend requires an
 * `Idempotency-Key`; the same key + same items replays the recorded return,
 * the same key + different items is a 409. `retry: false` — an automatic retry
 * must not invent a new request identity; the caller resubmits with the SAME key.
 */
export function useReturnSalesOrder() {
  const invalidate = useSalesInvalidation();
  return useMutation<SalesReturnResult, unknown, ReturnArgs>({
    mutationFn: async ({ id, input, idempotencyKey }) => {
      const json = salesReturnInput.parse(input);
      const env = await bffJson(`/api/bff/sales-orders/${id}/return`, salesReturnEnvelope, {
        method: "POST",
        json,
        headers: { "Idempotency-Key": idempotencyKey },
      });
      return env.data;
    },
    retry: false,
    onSuccess: (data) => invalidate(data.sales_order_id),
  });
}

/* ================= Phase 4 — Picking / Packing / Scanner ================= */

/** Resolve a barcode to its product + batch expiry metadata (read-only). */
export async function resolveBarcode(
  barcode: string,
  context: "lookup" | "pick" | "pack" | "stock_in" = "lookup",
  signal?: AbortSignal,
): Promise<ScanResolve> {
  const env = await bffJson("/api/bff/scan/resolve", scanResolveEnvelope, {
    query: { barcode, context },
    signal,
  });
  return env.data;
}

/** Cached resolve for the console's "current product" panel + FEFO metadata. */
export function useScanResolve(barcode: string | null, context: "pick" | "pack") {
  const b = (barcode ?? "").trim();
  return useQuery<ScanResolve>({
    queryKey: queryKeys.scanResolve(b, context),
    enabled: b.length > 0,
    queryFn: ({ signal }) => resolveBarcode(b, context, signal),
    staleTime: 30_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useStartPicking() {
  const invalidate = useSalesInvalidation();
  return useMutation<SalesMutationResult, unknown, number>({
    mutationFn: async (id) => {
      const env = await bffJson(`/api/bff/sales-orders/${id}/start-picking`, salesMutationEnvelope, {
        method: "POST",
      });
      return env.data;
    },
    retry: false, // never silently retry a state-changing action
    onSuccess: (data) => invalidate(data.sales_order_id),
  });
}

/**
 * One physical scan (or undo) keeps one `operationKey`, however often it is
 * sent: the backend counts a key once and answers a repeat with the recorded
 * result. That makes it safe to send again when no answer arrived.
 */
/** One count: a scanned barcode, or a quantity typed for one allocation (no barcode). */
export type ScanArgs = { id: number; operationKey: string; barcode?: string; quantity?: string; allocation_id?: number };
export type UndoArgs = { id: number; operationKey: string; allocation_id: number; quantity?: string };

/** An answer slower than this counts as no answer. */
const SCAN_TIMEOUT_MS = 15_000;
/** Waits before the second and the third time an unanswered scan or undo is sent. */
export const RESEND_DELAYS_MS = [1_000, 3_000];

const keyedSend = (operationKey: string) => ({
  method: "POST" as const,
  headers: { "Idempotency-Key": operationKey },
  signal: AbortSignal.timeout(SCAN_TIMEOUT_MS),
});
const resendUnanswered = {
  retry: (sent: number, error: unknown) => sent < RESEND_DELAYS_MS.length && !fulfillmentFailureIsDefinitive(error as FailureLike),
  retryDelay: (sent: number) => RESEND_DELAYS_MS[sent] ?? 0,
};

function useFulfillmentScan(kind: "scan-pick" | "scan-pack") {
  const invalidate = useSalesInvalidation();
  return useMutation<FulfillmentScanResult, unknown, ScanArgs>({
    mutationFn: async ({ id, operationKey, barcode, quantity, allocation_id }) => {
      const json: Record<string, unknown> = {};
      if (barcode !== undefined) json.barcode = barcode;
      if (quantity !== undefined) json.quantity = quantity;
      if (allocation_id !== undefined) json.allocation_id = allocation_id;
      const env = await bffJson(`/api/bff/sales-orders/${id}/${kind}`, fulfillmentScanEnvelope, {
        ...keyedSend(operationKey),
        json,
      });
      return env.data;
    },
    // Never optimistic: the local patch comes from the confirmed response.
    ...resendUnanswered,
    onSuccess: (data) => invalidate(data.sales_order_id),
  });
}

export const useScanPick = () => useFulfillmentScan("scan-pick");
export const useScanPack = () => useFulfillmentScan("scan-pack");

/**
 * Phase 12C.5 — reverse one unit of pick/pack scan progress. Counter-only on
 * the backend (no stock movement); the confirmed response is authoritative,
 * exactly like a scan, and sent again with the same key like one.
 */
function useFulfillmentUndo(kind: "undo-pick" | "undo-pack") {
  const invalidate = useSalesInvalidation();
  return useMutation<FulfillmentScanResult, unknown, UndoArgs>({
    mutationFn: async ({ id, operationKey, allocation_id, quantity }) => {
      const json: Record<string, unknown> = { allocation_id };
      if (quantity !== undefined) json.quantity = quantity;
      const env = await bffJson(`/api/bff/sales-orders/${id}/${kind}`, fulfillmentScanEnvelope, {
        ...keyedSend(operationKey),
        json,
      });
      return env.data;
    },
    ...resendUnanswered,
    onSuccess: (data) => invalidate(data.sales_order_id),
  });
}

/** Free the order for the next worker (the holder, or an admin), or take it over (admin). */
function useFulfillmentHolder(action: "release" | "takeover") {
  const invalidate = useSalesInvalidation();
  return useMutation<FulfillmentHolderResult, unknown, number>({
    mutationFn: async (id) => {
      const env = await bffJson(`/api/bff/sales-orders/${id}/fulfillment/${action}`, fulfillmentHolderEnvelope, {
        method: "POST",
      });
      return env.data;
    },
    retry: false,
    // refused = someone else holds it by now: show who
    onSettled: (_data, _error, id) => invalidate(id),
  });
}

export const useReleaseFulfillment = () => useFulfillmentHolder("release");
export const useTakeOverFulfillment = () => useFulfillmentHolder("takeover");

export const useUndoPick = () => useFulfillmentUndo("undo-pick");
export const useUndoPack = () => useFulfillmentUndo("undo-pack");

type CompleteArgs = { id: number } & CompleteFulfillmentInput;

function useCompleteFulfillment(kind: "complete-picking" | "complete-packing") {
  const invalidate = useSalesInvalidation();
  return useMutation<SalesMutationResult, unknown, CompleteArgs>({
    mutationFn: async ({ id, allocations }) => {
      const json = completeFulfillmentInput.parse({ allocations });
      const env = await bffJson(`/api/bff/sales-orders/${id}/${kind}`, salesMutationEnvelope, {
        method: "POST",
        json,
      });
      return env.data;
    },
    retry: false, // never silently retry a state-changing action
    onSuccess: (data) => invalidate(data.sales_order_id),
  });
}

export const useCompletePicking = () => useCompleteFulfillment("complete-picking");
export const useCompletePacking = () => useCompleteFulfillment("complete-packing");

export function usePackingSlipData(id: number | string | null, enabled = true) {
  return useQuery<PackingSlipData>({
    queryKey: queryKeys.sales.packingSlip(id ?? "none"),
    enabled: enabled && id !== null && id !== undefined,
    queryFn: async ({ signal }) => {
      const env = await bffJson(
        `/api/bff/sales-orders/${id}/packing-slip-data`,
        packingSlipDataEnvelope,
        { signal },
      );
      return env.data;
    },
    staleTime: 10_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export function useShippingLabelData(id: number | string | null, enabled = true) {
  return useQuery<ShippingLabelData>({
    queryKey: queryKeys.sales.shippingLabel(id ?? "none"),
    enabled: enabled && id !== null && id !== undefined,
    queryFn: async ({ signal }) => {
      const env = await bffJson(
        `/api/bff/sales-orders/${id}/shipping-label-data`,
        shippingLabelDataEnvelope,
        { signal },
      );
      return env.data;
    },
    staleTime: 10_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

export interface ProductLite {
  id: number;
  sku: string;
  product_name: string;
  barcode: string | null;
  track_batch: boolean;
  track_expiry: boolean;
  /** the unit its stock is counted in */
  unit_name?: string | null;
  units?: ProductUnit[];
}

/**
 * id → { sku, product_name, barcode } for the lines of an order or a report,
 * switched-off products included. Asked for by id, a hundred at a time.
 */
export function useProductLookup(productIds: number[]) {
  const ids = Array.from(new Set(productIds)).sort((a, b) => a - b);
  return useQuery<Record<number, ProductLite>>({
    queryKey: ["products", "lookup", ids],
    enabled: ids.length > 0,
    queryFn: async ({ signal }) => {
      const hundreds = Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => ids.slice(i * 100, (i + 1) * 100));
      const pages = await Promise.all(
        hundreds.map((some) =>
          bffJson("/api/bff/products", productListEnvelope, {
            query: { page: 1, page_size: 100, status: "all", ids: some.join(",") },
            signal,
          }),
        ),
      );
      const map: Record<number, ProductLite> = {};
      for (const p of pages.flatMap((env) => env.data.items)) {
        map[p.id] = {
          id: p.id,
          sku: p.sku,
          product_name: p.product_name,
          barcode: p.barcode ?? null,
          track_batch: p.track_batch,
          track_expiry: p.track_expiry,
          unit_name: p.unit_name,
          units: p.units,
        };
      }
      return map;
    },
    staleTime: 60_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}
