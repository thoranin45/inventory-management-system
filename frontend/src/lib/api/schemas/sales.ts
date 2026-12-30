import { z } from "zod";
import { compareDecimals } from "@/lib/decimal";
import { apiEnvelope, decimalString, paginated } from "./common";
import { addressPartsField, foldAddressKeys } from "@/lib/thai-address";
import { nullableText } from "./finance-fields";
import { addressPartsRowSchema } from "./master-data";
import { PAYMENT_METHODS } from "./payments";
import { fitsBaseUnit, lineUnitFields, lineUnitInput, productUnitSchema, oneLinePerUnit, SAME_UNIT_TWICE } from "./units";

/**
 * Sales Order contracts — verified against real FastAPI responses (Phase 3
 * live gate). Two serialisation styles co-exist and are both tolerated:
 *   • LIST  → fixed-scale decimal strings ("2330.00")     [paginated_body]
 *   • DETAIL → money/qty as JSON numbers (2330.0, 5)       [success_response]
 * We normalise everything to a string and never do float arithmetic on it.
 */
const numeric = z
  .union([z.string(), z.number()])
  .transform((v) => (typeof v === "number" ? String(v) : v.trim()));

/* ---------------- lifecycle vocabulary (backend-authoritative) ---------------- */
export const SO_STATUSES = [
  "DRAFT",
  "CONFIRMED",
  "PICKING",
  "PACKING",
  "READY_TO_SHIP",
  "SHIPPED",
  "COMPLETED",
  "CANCELLED",
] as const;
export type SoStatus = (typeof SO_STATUSES)[number];

/** Ordered pipeline used by the SalesLifecycle component. CANCELLED is a branch. */
export const SO_PIPELINE: SoStatus[] = [
  "DRAFT",
  "CONFIRMED",
  "PICKING",
  "PACKING",
  "READY_TO_SHIP",
  "SHIPPED",
  "COMPLETED",
];

export const SO_STATUS_LABEL: Record<string, string> = {
  DRAFT: "Draft",
  CONFIRMED: "Confirmed",
  PICKING: "Picking",
  PACKING: "Packing",
  READY_TO_SHIP: "Ready to ship",
  SHIPPED: "Shipped",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
};

/* ---------------- C1: sales channel + ship-to ---------------- */
/** Where an order came from. DIRECT is the default and every order made before C1. */
export const SALES_CHANNELS = ["DIRECT", "STORE", "PHONE", "LINE", "FACEBOOK", "OTHER"] as const;
export type SalesChannel = (typeof SALES_CHANNELS)[number];
const channelField = z
  .string()
  .nullish()
  .transform((v) => ((SALES_CHANNELS as readonly string[]).includes(v ?? "") ? v : "DIRECT") as SalesChannel);

/** Statuses in which the ship-to can still change (the API decides; mirrors SHIP_TO_EDITABLE). */
export const SHIP_TO_EDITABLE_STATUSES = ["DRAFT", "CONFIRMED", "PICKING", "PACKING", "READY_TO_SHIP"] as const;

export const shipToSchema = z.object({
  name: z.string().nullish(),
  phone: z.string().nullish(),
  address: z.string().nullish(),
  address_parts: addressPartsRowSchema.nullish(),
  note: z.string().nullish(),
  /** "order" = the order's own snapshot; "customer" = an order made before C1, the customer's current details */
  source: z.string().nullish(),
  /** the snapshot says just what the customer's own details say today */
  matches_customer: z.boolean().nullish(),
});
export type ShipTo = z.infer<typeof shipToSchema>;

/** C1: the ship-to an admin types (create or change). Blank texts are dropped. */
export const shipToInput = z.preprocess(
  (v) => foldAddressKeys(v, ["address"]),
  z.object({
    name: z.string().trim().min(1, "Enter who receives the parcel").max(255, "Use at most 255 characters"),
    phone: nullableText(50, "Phone"),
    address_parts: addressPartsField,
    note: nullableText(300, "Delivery note"),
  }),
);
export type ShipToInput = z.infer<typeof shipToInput>;

/* ---------------- what an order says besides its goods ---------------- */
/** As typed; a blank one is empty on the order. */
export const orderDetailsInput = z.object({
  customer_reference: z.string().trim().max(100),
  promised_date: z.string(),
  notes: z.string().trim().max(1000),
});
export type OrderDetails = z.infer<typeof orderDetailsInput>;
export const deliveryInput = z.object({
  carrier: z.string().trim().max(100),
  tracking_number: z.string().trim().max(100),
});
export type DeliveryInput = z.infer<typeof deliveryInput>;
/** Statuses in which the courier and the tracking number can change (mirrors DELIVERY_EDITABLE). */
export const DELIVERY_EDITABLE_STATUSES = ["CONFIRMED", "PICKING", "PACKING", "READY_TO_SHIP", "SHIPPED", "COMPLETED"] as const;
/** Couriers offered as a shortcut; any other name can be typed. */
export const CARRIERS = ["ไปรษณีย์ไทย", "Flash Express", "J&T Express", "KEX Express", "SPX Express", "Lalamove"];

/** attention_reason values seen from the backend (nullable). */
export const SO_ATTENTION_LABEL: Record<string, string> = {
  expired_allocation: "Blocked — an allocated batch has expired. Re-allocation is required before this order can proceed.",
};

/* ---------------- one worker per order ---------------- */
/** Who is picking or packing the order now. Null = the next person to scan takes it. */
export const fulfillmentHolderSchema = z.object({
  user_id: z.number(),
  username: z.string().nullable(),
  since: z.string().nullable(),
});
export type FulfillmentHolder = z.infer<typeof fulfillmentHolderSchema>;

/* ---------------- GET /sales-orders/  (list) ---------------- */
/** RECORDED: the invoice is settled, so the money is in the books. MARKED: only our mark says so. */
export const PAYMENT_STATES = ["MARKED", "PART", "RECORDED"] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];

const orderPaidMark = { amount: decimalString, paid_on: z.string(), method: z.string() };
/** The mark on its own, as an invoice of the order carries it. */
export const orderPaidSchema = z.object(orderPaidMark);
export const orderPaymentSchema = z.object({
  state: z.enum(PAYMENT_STATES).nullable(),
  /** the issued invoice, or what one made now would come to, VAT included */
  amount_due: decimalString,
  paid: z.object({ ...orderPaidMark, marked_by: z.string().nullish(), marked_at: z.string().nullish() }).nullable(),
  receipts: z.array(z.object({ id: z.number(), receipt_number: z.string() })),
});
export type OrderPayment = z.infer<typeof orderPaymentSchema>;

/** PUT /sales-orders/{id}/paid (admin) */
export const orderPaidInput = z.object({
  amount: z.string().trim().regex(/^\d{1,12}(\.\d{1,2})?$/).refine((v) => Number(v) > 0),
  paid_on: z.string().min(1),
  method: z.enum(PAYMENT_METHODS),
});
export type OrderPaidInput = z.infer<typeof orderPaidInput>;

export const salesOrderRowSchema = z.object({
  id: z.number(),
  so_number: z.string().nullable(),
  customer_id: z.number().nullable(),
  customer_name: z.string().nullable(),
  status: z.string(),
  sales_channel: channelField,
  item_count: z.number(),
  total_quantity: decimalString,
  total_amount: decimalString,
  created_at: z.string().nullish(),
  promised_date: z.string().nullish(),
  tracking_number: z.string().nullish(),
  payment_state: z.enum(PAYMENT_STATES).nullish(),
  last_activity_at: z.string().nullish(),
  picked_pct: z.number(),
  packed_pct: z.number(),
  attention_reason: z.string().nullable(),
  fulfillment_holder: fulfillmentHolderSchema.nullish(),
});
export type SalesOrderRow = z.infer<typeof salesOrderRowSchema>;
export const salesOrderListEnvelope = apiEnvelope(paginated(salesOrderRowSchema));
export type SalesOrderListEnvelope = z.infer<typeof salesOrderListEnvelope>;

/** Sort fields the backend accepts for /sales-orders/ */
export const SO_SORT_FIELDS = ["id", "created_at", "status", "so_number", "total_amount", "promised_date"] as const;
export type SoSortField = (typeof SO_SORT_FIELDS)[number];

/**
 * Work-queue tabs. `status` is the value sent to the backend `status` filter;
 * `null` means no server filter. "attention" has no server-side filter — it is
 * a client predicate on `attention_reason != null` over the fetched page.
 */
export const SO_FILTER_TABS = [
  { key: "all", label: "All", status: null as string | null, clientOnly: false },
  { key: "DRAFT", label: "Draft", status: "DRAFT", clientOnly: false },
  { key: "CONFIRMED", label: "Confirmed", status: "CONFIRMED", clientOnly: false },
  { key: "PICKING", label: "Picking", status: "PICKING", clientOnly: false },
  { key: "PACKING", label: "Packing", status: "PACKING", clientOnly: false },
  { key: "READY_TO_SHIP", label: "Ready to ship", status: "READY_TO_SHIP", clientOnly: false },
  { key: "attention", label: "Attention", status: null as string | null, clientOnly: true },
] as const;
export type SoFilterKey = (typeof SO_FILTER_TABS)[number]["key"];

/* ---------------- GET /sales-orders/{id}  (detail) ---------------- */
export const salesFulfillmentAllocationSchema = z.object({
  id: z.number(),
  batch_id: z.number().nullable(),
  lot_no: z.string().nullish(),
  stock_balance_id: z.number().nullable(),
  quantity: numeric,
  picked_quantity: numeric,
  packed_quantity: numeric,
});

export const salesOrderItemSchema = z.object({
  id: z.number(),
  sales_order_id: z.number(),
  product_id: z.number(),
  quantity: numeric,
  unit_price: numeric,
  /** taken off at the counter; orders made in the office have none */
  discount_amount: numeric.optional(),
  total_price: numeric,
  ...lineUnitFields,
  batch_allocations: z
    .array(z.object({ id: z.number(), batch_id: z.number().nullable(), quantity: numeric }))
    .default([]),
  fulfillment_allocations: z.array(salesFulfillmentAllocationSchema).default([]),
});
export type SalesOrderItem = z.infer<typeof salesOrderItemSchema>;

export const salesOrderDetailSchema = z.object({
  id: z.number(),
  so_number: z.string().nullable(),
  customer_id: z.number().nullable(),
  customer_name: z.string().nullish(),
  status: z.string(),
  total_amount: numeric,
  created_at: z.string().nullish(),
  items: z.array(salesOrderItemSchema).default([]),
  picked_at: z.string().nullable(),
  picked_by_user_id: z.number().nullable(),
  packed_at: z.string().nullable(),
  packed_by_user_id: z.number().nullable(),
  shipped_at: z.string().nullable(),
  shipped_by_user_id: z.number().nullable(),
  shipment_number: z.string().nullable(),
  sales_channel: channelField,
  ship_to: shipToSchema.nullish(),
  customer_reference: z.string().nullish(),
  promised_date: z.string().nullish(),
  notes: z.string().nullish(),
  carrier: z.string().nullish(),
  tracking_number: z.string().nullish(),
  /** what the customer pays for the delivery, on top of the goods */
  delivery_fee: decimalString.nullish(),
  payment: orderPaymentSchema.nullish(),
  fulfillment_holder: fulfillmentHolderSchema.nullish(),
  attention_reason: z.string().nullish(),
});
export type SalesOrderDetail = z.infer<typeof salesOrderDetailSchema>;
export const salesOrderDetailEnvelope = apiEnvelope(salesOrderDetailSchema);

/* ---------------- mutation responses ---------------- */
export const salesMutationResultSchema = z.object({
  sales_order_id: z.number(),
  so_number: z.string().nullable(),
  status: z.string(),
  shipment_number: z.string().nullable().optional(),
  total_amount: numeric.optional(),
});
export const salesMutationEnvelope = apiEnvelope(salesMutationResultSchema);
export type SalesMutationResult = z.infer<typeof salesMutationResultSchema>;

/* ---------------- POST /sales-orders/  request (admin) ----------------
   customer_id > 0 ; items min 1, unique product_id ;
   quantity > 0 (3dp) ; unit_price > 0 (2dp). Kept as strings. */
export const decimalInput = (dp: number, label: string) =>
  z
    .string()
    .trim()
    .regex(/^\d+(\.\d+)?$/, `${label} must be a number`)
    .refine((v) => Number(v) > 0, `${label} must be greater than 0`)
    .refine((v) => (v.split(".")[1]?.length ?? 0) <= dp, `${label} allows at most ${dp} decimal places`);

export const salesOrderLineFields = z.object({
  product_id: z.number().int().positive("Choose a product"),
  quantity: decimalInput(3, "Quantity"),
  unit_price: decimalInput(2, "Unit price"),
  ...lineUnitInput,
});
export const salesOrderLineInput = salesOrderLineFields.superRefine(fitsBaseUnit);
export type SalesOrderLineInput = z.infer<typeof salesOrderLineInput>;

export const createSalesOrderInput = z.object({
  customer_id: z.number().int().positive("Choose a customer"),
  // C1: omitted -> DIRECT; no ship_to -> the API copies the customer's details
  sales_channel: z.enum(SALES_CHANNELS).optional(),
  ship_to: shipToInput.optional(),
  delivery_fee: decimalInput(2, "Delivery fee").optional(),
  // left out = empty, also when a draft is written again
  ...orderDetailsInput.partial().shape,
  items: z
    .array(salesOrderLineInput)
    .min(1, "Add at least one product line")
    .refine(oneLinePerUnit, SAME_UNIT_TWICE),
});
export type CreateSalesOrderInput = z.infer<typeof createSalesOrderInput>;

/** Whose order a chat order is: one of the two customers. */
const chatContactInput = z.object({ phone: nullableText(50, "Phone").optional(), address_parts: addressPartsField.optional() });
const chatBuyerInput = z.object({
  customer_id: createSalesOrderInput.shape.customer_id.optional(),
  new_customer: chatContactInput.extend({ customer_name: z.string().trim().min(1).max(255) }).optional(),
  /** kept with the customer where that is still empty */
  customer_contact: chatContactInput.optional(),
  link_line: z.boolean().optional(),
  link_messenger: z.boolean().optional(),
});
export type ChatBuyerInput = z.infer<typeof chatBuyerInput>;
/** POST /chat-orders/{id}/sales-order */
export const createChatSalesOrderInput = createSalesOrderInput.omit({ customer_id: true }).extend(chatBuyerInput.shape);
export type CreateChatSalesOrderInput = z.infer<typeof createChatSalesOrderInput>;

/* ---------------- GET /sales-orders/availability ---------------- */
/** What confirming an order could reserve now, in the unit the stock is counted in. */
export const sellableStockEnvelope = apiEnvelope(z.array(z.object({ product_id: z.number(), available: numeric })));

/* ---------------- customers (selector) ---------------- */
export const customerRowSchema = z.object({
  id: z.number(),
  customer_name: z.string(),
  phone: z.string().nullish(),
  email: z.string().nullish(),
  address: z.string().nullish(),
  line_status: z.enum(["NONE", "LINKED", "BLOCKED"]).nullish(),
  messenger_status: z.enum(["NONE", "LINKED"]).nullish(),
  /** the walk-in customer: no contact details and no LINE or Facebook account can be its own */
  stands_for_everybody: z.boolean().nullish(),
});
export type CustomerRow = z.infer<typeof customerRowSchema>;
export const customerListEnvelope = apiEnvelope(paginated(customerRowSchema));

/* ================================================================
 * Phase 4 — Picking / Packing / Scanner
 * ================================================================ */

/** Work-queue status sets (backend vocabulary only). */
export const PICKING_QUEUE_STATUSES = ["CONFIRMED", "PICKING"] as const;
export const PACKING_QUEUE_STATUSES = ["PACKING"] as const;

/** Lifecycle transitions the frontend drives (backend is authoritative). */
export const FULFILLMENT_TRANSITIONS = {
  "start-picking": { from: "CONFIRMED", to: "PICKING" },
  "complete-picking": { from: "PICKING", to: "PACKING" },
  "complete-packing": { from: "PACKING", to: "READY_TO_SHIP" },
} as const;

/* ---- POST /sales-orders/{id}/scan-pick | scan-pack ---- */
export const fulfillmentScanInput = z.object({
  barcode: z.string().min(1).max(100),
  quantity: decimalString.optional(), // default "1" server-side; >0, 3dp
  allocation_id: z.number().int().positive().optional(),
});
export type FulfillmentScanInput = z.infer<typeof fulfillmentScanInput>;

/** scan-pick / scan-pack success payload — money/qty as JSON numbers → string. */
export const fulfillmentScanResultSchema = z.object({
  sales_order_id: z.number(),
  so_number: z.string().nullable(),
  status: z.string(),
  shipment_number: z.string().nullable().optional(),
  allocation_id: z.number(),
  quantity: numeric,
  picked_quantity: numeric,
  packed_quantity: numeric,
});
export type FulfillmentScanResult = z.infer<typeof fulfillmentScanResultSchema>;
export const fulfillmentScanEnvelope = apiEnvelope(fulfillmentScanResultSchema);

/**
 * Machine-readable scan error codes the backend returns in `message` (409/404).
 * Anything else falls through to the generic ApiError copy.
 */
export const SCAN_ERROR_COPY: Record<string, string> = {
  BARCODE_NOT_FOUND: "That barcode isn’t a known product. Nothing was counted.",
  PRODUCT_NOT_IN_ORDER: "That product isn’t on this order. Nothing was counted.",
  ALLOCATION_IDENTIFICATION_REQUIRED: "More than one allocation matches — choose which batch this scan counts against.",
  ALLOCATION_SCAN_EXCEEDS_REMAINING: "That would exceed the quantity required for this allocation. Nothing was counted.",
  ALLOCATION_NOT_IN_ORDER: "That line isn’t part of this order. Nothing was counted.",
  SCANNED_PRODUCT_MISMATCHES_LINE: "That item doesn’t match the line you’re scanning. Nothing was counted.",
  UNDO_BELOW_ZERO: "There’s nothing left to undo on that line.",
  UNDO_BELOW_PACKED: "Can’t undo below what’s already packed on that line.",
  FULFILLMENT_HELD_BY_OTHER: "Someone else is working on this order. Nothing was changed.",
};

/* ---- POST /sales-orders/{id}/fulfillment/release | takeover ---- */
export const fulfillmentHolderResultSchema = z.object({
  sales_order_id: z.number(),
  so_number: z.string().nullable(),
  status: z.string(),
  fulfillment_holder: fulfillmentHolderSchema.nullable(),
});
export type FulfillmentHolderResult = z.infer<typeof fulfillmentHolderResultSchema>;
export const fulfillmentHolderEnvelope = apiEnvelope(fulfillmentHolderResultSchema);

/* ---- POST /sales-orders/{id}/complete-picking | complete-packing ---- */
export const completeFulfillmentLine = z.object({
  allocation_id: z.number().int().positive(),
  quantity: decimalString, // must equal the allocation's required quantity
});
export const completeFulfillmentInput = z.object({
  allocations: z.array(completeFulfillmentLine).min(1),
});
export type CompleteFulfillmentInput = z.infer<typeof completeFulfillmentInput>;

/* ---- GET /scan/resolve?barcode=&context=lookup|stock_in|pick|pack ---- */
export const scanResolveBatchSchema = z.object({
  id: z.number(),
  lot_no: z.string().nullable(),
  expiry_date: z.string().nullable(),
  days_to_expiry: z.number().nullable(),
  is_expired: z.boolean(),
  is_near_expiry: z.boolean(),
  operational_available_quantity: numeric,
});
export type ScanResolveBatch = z.infer<typeof scanResolveBatchSchema>;

export const scanResolveSchema = z.object({
  barcode: z.string(),
  context: z.string(),
  product: z.object({
    id: z.number(),
    sku: z.string(),
    product_name: z.string(),
    track_batch: z.boolean(),
    track_expiry: z.boolean(),
    operational_available_quantity: numeric,
    // Phase 12D — lets a lookup-only caller (Stock page scan) classify
    // In stock / Low stock / Out of stock without a second round trip.
    minimum_stock: numeric.nullish(),
    safety_stock: numeric.nullish(),
    unit_name: z.string().nullish(),
    units: z.array(productUnitSchema).optional(),
  }),
  /** the bigger unit this bar code is on (a carton); null for the product's own */
  unit_id: z.number().nullish(),
  batches: z.array(scanResolveBatchSchema).default([]),
  as_of_date: z.string().nullish(),
});
export type ScanResolve = z.infer<typeof scanResolveSchema>;
export const scanResolveEnvelope = apiEnvelope(scanResolveSchema);

/* ---- GET /sales-orders/{id}/packing-slip-data ---- */
export const packingSlipDataSchema = z.object({
  so_number: z.string().nullable(),
  status: z.string(),
  created_at: z.string().nullish(),
  shipment_number: z.string().nullable(),
  // UI pack 3c: our company as the sender (today's company profile)
  sender: z
    .object({
      name: z.string().nullable(),
      address: z.string().nullable(),
      phone: z.string().nullable(),
    })
    .nullish(),
  customer: z.object({
    id: z.number().nullable(),
    name: z.string().nullable(),
    address: z.string().nullable(),
    phone: z.string().nullable(),
    note: z.string().nullish(), // C1: the order's delivery note
  }),
  items: z.array(
    z.object({
      product_id: z.number(),
      quantity: numeric,
      ...lineUnitFields,
      batch_allocations: z
        .array(z.object({ id: z.number(), batch_id: z.number().nullable(), quantity: numeric }))
        .default([]),
      fulfillment_allocations: z.array(salesFulfillmentAllocationSchema).default([]),
    }),
  ).default([]),
});
export type PackingSlipData = z.infer<typeof packingSlipDataSchema>;
export const packingSlipDataEnvelope = apiEnvelope(packingSlipDataSchema);

/* ---- GET /sales-orders/{id}/shipping-label-data ---- */
export const shippingLabelDataSchema = z.object({
  so_number: z.string().nullable(),
  shipment_number: z.string().nullable(),
  status: z.string(),
  shipped_at: z.string().nullable(),
  // UI pack 3c: our company as the sender (today's company profile)
  ship_from: z
    .object({
      name: z.string().nullable(),
      address: z.string().nullable(),
      phone: z.string().nullable(),
    })
    .nullish(),
  ship_to: z.object({
    name: z.string().nullable(),
    address: z.string().nullable(),
    phone: z.string().nullable(),
    note: z.string().nullish(), // C1: the order's delivery note
  }),
  total_quantity: numeric,
  order_barcode: z.string().nullable(),
});
export type ShippingLabelData = z.infer<typeof shippingLabelDataSchema>;
export const shippingLabelDataEnvelope = apiEnvelope(shippingLabelDataSchema);

/* ================================================================ Phase 9 ===
 * Shipping / Complete / Return. Verified against the live backend:
 *   POST /sales-orders/{id}/ship      → require_warehouse, READY_TO_SHIP → SHIPPED,
 *       no body, shipment_number auto = "SHIP-{id:06d}"
 *   POST /sales-orders/{id}/complete  → require_admin, SHIPPED → COMPLETED, no body
 *   POST /sales-orders/{id}/return    → require_warehouse, SHIPPED|COMPLETED only,
 *       body { items:[{product_id, quantity, reason?}] } — PER PRODUCT, no batch id.
 *       Order status is unchanged; the return is a stock + audit event.
 * ========================================================================== */

/** State-conflict message shape: "Sales Order state conflict: X; requires Y". */
export const SO_STATE_CONFLICT_RE = /^Sales Order state conflict: (\w+); requires (\w+)$/;

export const SHIP_STARTABLE_STATUS = "READY_TO_SHIP";
/** `ship-in-one-step` starts here (admin only): nobody has begun to pick yet. */
export const ONE_STEP_SHIP_STATUSES = ["DRAFT", "CONFIRMED"] as const;
export const COMPLETE_STARTABLE_STATUS = "SHIPPED";
export const RETURNABLE_STATUSES = ["SHIPPED", "COMPLETED"] as const;

/** V1-H1: backend message for a reused Idempotency-Key with a different payload (409). */
export const RETURN_KEY_CONFLICT = "Idempotency-Key already used with a different payload";

export const SALES_SHIP_ERROR_COPY: Record<string, string> = {
  "Insufficient reserved or on-hand stock":
    "Stock moved since packing — the reserved quantity is no longer on hand. Refresh and re-check the allocation.",
  "Only completed Sales Order can be returned":
    "Only a shipped or completed order can be returned.",
  // V1-H1: same Idempotency-Key, different items — the earlier submit may already be recorded.
  // P0-A5: the drawer never rotates the key or unlocks a new return after this.
  [RETURN_KEY_CONFLICT]:
    "This return's request key was already used with different quantities, so a return may already be recorded. Check this order's SALES_RETURN movements in Inventory › Ledger before doing anything else.",
};

export function shipErrorCopy(message: string | undefined): string | undefined {
  if (!message) return undefined;
  if (SALES_SHIP_ERROR_COPY[message]) return SALES_SHIP_ERROR_COPY[message];
  const m = SO_STATE_CONFLICT_RE.exec(message);
  if (m) return `This order is ${SO_STATUS_LABEL[m[1]] ?? m[1]} — the action needs it to be ${SO_STATUS_LABEL[m[2]] ?? m[2]}.`;
  if (/^Allocation not completely picked and packed/.test(message)) return "An allocation isn't fully picked and packed yet — finish packing before shipping.";
  if (/^Expired allocated batch/.test(message)) return `${message}. An allocated batch has expired — the order can't ship until it is re-allocated.`;
  if (/^Return quantity exceeds remaining returnable/.test(message)) return message; // carries "Remaining: N" — show verbatim
  if (/not found in this sales order$/.test(message)) return message;
  return undefined;
}

/* ---- return request ---- */
/**
 * A return quantity at the backend's scale: digits, then up to 3 decimals.
 * The one rule for what a return line may send AND for the returned_quantity
 * a 2xx must carry to confirm it (`confirmsReturnIntent`).
 */
const RETURN_QTY_RE = /^\d+(?:\.\d{1,3})?$/;

export const salesReturnLineInput = z.object({
  product_id: z.number().int().positive(),
  quantity: z
    .string()
    .trim()
    .regex(RETURN_QTY_RE, "Quantity must be a number with up to 3 decimals")
    .refine((v) => Number(v) > 0, "Quantity must be greater than zero"),
  reason: z.string().trim().max(255, "Reason must be 255 characters or fewer").optional().transform((v) => (v ? v : undefined)),
});
export type SalesReturnLineInput = z.infer<typeof salesReturnLineInput>;

export const salesReturnInput = z.object({
  items: z.array(salesReturnLineInput).min(1, "Add at least one line to return"),
});
export type SalesReturnInput = z.infer<typeof salesReturnInput>;

/* ---- return response ---- */
export const salesReturnItemResultSchema = z.object({
  product_id: z.number(),
  returned_quantity: numeric,
  previously_returned: numeric,
  total_returned: numeric,
  remaining_returnable: numeric,
});
export type SalesReturnItemResult = z.infer<typeof salesReturnItemResultSchema>;

export const salesReturnResultSchema = z.object({
  sales_order_id: z.number(),
  so_number: z.string().nullable(),
  returned_items: z.array(salesReturnItemResultSchema).default([]),
});
export type SalesReturnResult = z.infer<typeof salesReturnResultSchema>;
export const salesReturnEnvelope = apiEnvelope(salesReturnResultSchema);

/* ================================================================ P0-A5 ===
 * What a Sales Return response PROVES about a pending return intent.
 * ========================================================================== */

/**
 * The part of a 2xx return body that must answer the intent that was sent.
 * Strict, with no defaults: `salesReturnResultSchema` turns a missing
 * `returned_items` into [], which must never count as a confirmation.
 */
export const salesReturnConfirmationSchema = z.object({
  sales_order_id: z.number().int().positive(),
  returned_items: z
    .array(z.object({ product_id: z.number().int().positive(), returned_quantity: numeric }))
    .min(1),
});

/**
 * A 2xx counts as "recorded" only when it answers THIS intent: the same
 * order, and exactly one returned line per sent line, with the same product
 * and the same quantity at 3 decimals. A replay keeps the FIRST request's
 * line order, so lines are matched by product, not by position. Anything
 * else (unparseable, another order, a missing/extra/duplicate line, another
 * quantity) is not a confirmation: the outcome stays unknown.
 */
export function confirmsReturnIntent(
  data: unknown,
  salesOrderId: number,
  sent: readonly Pick<SalesReturnLineInput, "product_id" | "quantity">[],
): boolean {
  const parsed = salesReturnConfirmationSchema.safeParse(data);
  if (!parsed.success || parsed.data.sales_order_id !== salesOrderId) return false;
  const lines = parsed.data.returned_items;
  if (lines.length !== sent.length) return false;
  const seen = new Set<number>();
  for (const line of lines) {
    const item = sent.find((i) => i.product_id === line.product_id);
    if (!item || seen.has(line.product_id)) return false;
    if (!RETURN_QTY_RE.test(line.returned_quantity) || !RETURN_QTY_RE.test(item.quantity)) return false;
    if (compareDecimals(line.returned_quantity, item.quantity) !== 0) return false;
    seen.add(line.product_id);
  }
  return true;
}

/*
 * The ONLY refusals that prove a return was NOT recorded. The backend has no
 * machine-readable error codes, so each is recognised by its HTTP status AND
 * its complete message, copied from return_sales_order_items_service in
 * app/services/sales_order_service.py. Each is raised under the sales-order row
 * lock AFTER the Idempotency-Key receipt lookup (a key that was recorded
 * replays its stored 200 instead), inside the same transaction as the receipt
 * and the stock change, so the whole return rolls back. Every pattern is
 * anchored and its parameter parts are constrained:
 *   - product id: 1–10 digits with no leading zero. That admits every
 *     PostgreSQL integer key (max 2147483647) and stays a safe JS integer;
 *     it is a digit-count bound, not a range check, so it also admits
 *     2147483648–9999999999;
 *   - Remaining: Python's str() of a scale-3 Decimal (no sign, no exponent,
 *     at most 3 decimals).
 * Anything else — including a near-miss of these — leaves the outcome unknown.
 */
/** 409, sales_order_service.py:506-513 — the order is not SHIPPED/COMPLETED. */
export const RETURN_REFUSED_NOT_RETURNABLE = "Only completed Sales Order can be returned";
/** 400, sales_order_service.py:536-544 — `f"Product {product_id} not found in this sales order"`; id: 1–10 digits (see above). */
export const RETURN_REFUSED_PRODUCT_NOT_IN_ORDER_RE = /^Product ([1-9]\d{0,9}) not found in this sales order$/;
/**
 * 409, sales_order_service.py:558-572 — `"Return quantity exceeds remaining returnable quantity
 * for product {product_id}. Remaining: {remaining_returnable}"`; id: 1–10 digits (see above).
 */
export const RETURN_REFUSED_OVER_REMAINING_RE =
  /^Return quantity exceeds remaining returnable quantity for product ([1-9]\d{0,9})\. Remaining: (\d{1,15}(?:\.\d{1,3})?)$/;
/** 409, sales_order_service.py:737-746 — the batch allocations can't take the quantity. */
export const RETURN_REFUSED_OVER_BATCH_ALLOCATION = "Return quantity exceeds available batch allocation";

export type ReturnRefusal =
  | { kind: "not_returnable" }
  | { kind: "product_not_in_order"; productId: number }
  | { kind: "over_remaining"; productId: number; remaining: string }
  | { kind: "over_batch_allocation" };

/** One of the four terminal refusals above, or null (= the outcome is unknown). */
export function classifyReturnRefusal(status: number, message: string): ReturnRefusal | null {
  if (status === 409 && message === RETURN_REFUSED_NOT_RETURNABLE) return { kind: "not_returnable" };
  if (status === 409 && message === RETURN_REFUSED_OVER_BATCH_ALLOCATION) return { kind: "over_batch_allocation" };
  if (status === 400) {
    const m = RETURN_REFUSED_PRODUCT_NOT_IN_ORDER_RE.exec(message);
    if (m) return { kind: "product_not_in_order", productId: Number(m[1]) };
  }
  if (status === 409) {
    const m = RETURN_REFUSED_OVER_REMAINING_RE.exec(message);
    if (m) return { kind: "over_remaining", productId: Number(m[1]), remaining: m[2] };
  }
  return null;
}
