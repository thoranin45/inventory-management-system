import { z } from "zod";

import { compareDecimals, divideDecimals, multiplyDecimals } from "@/lib/decimal";
import { attachmentCount } from "./attachments";
import { apiEnvelope, decimalString, paginated } from "./common";
import { addMoney, AGING_BUCKETS, PAYMENT_METHODS } from "./payments";
import { lineUnitFields, type LineUnit } from "./units";

/**
 * F4b: supplier bills (BL), payment vouchers (PV) and AP aging. Mirrors
 * app/services/payables_service.py (/supplier-bills, /payment-vouchers). Totals and
 * balances always come from the server; forms only send lines and amounts.
 */

export const BILL_FILTER_TABS = ["all", "OPEN", "OVERDUE", "PAID", "DRAFT", "VOID"] as const;
export const VOUCHER_FILTER_TABS = ["all", "ISSUED", "VOID"] as const;

const snapshotSchema = z.record(z.string(), z.union([z.string(), z.boolean(), z.number(), z.null()]));

/* ---------------- bills ---------------- */

export const billRowSchema = z.object({
  id: z.number(),
  bill_number: z.string().nullable(),
  status: z.string(),
  is_overdue: z.boolean(),
  payment_status: z.string().nullish(),
  supplier_id: z.number(),
  supplier_name: z.string().nullish(),
  purchase_order_id: z.number().nullish(),
  po_number: z.string().nullish(),
  supplier_invoice_no: z.string().nullish(),
  supplier_invoice_date: z.string().nullish(),
  bill_date: z.string().nullish(),
  due_date: z.string().nullish(),
  credit_days: z.number(),
  vat_amount: decimalString,
  grand_total: decimalString,
  paid_total: decimalString,
  balance: decimalString,
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
  attachment_count: attachmentCount,
});
export type BillRow = z.infer<typeof billRowSchema>;
export const billListEnvelope = apiEnvelope(paginated(billRowSchema));

/** What a line without a product is a cost of. */
export const expenseAccountSchema = z.object({
  id: z.number(),
  code: z.string(),
  name_th: z.string(),
  name_en: z.string().nullable(),
  account_type: z.string(),
});
export type ExpenseAccount = z.infer<typeof expenseAccountSchema>;

/** ``default_account``: used when a line names none. ``last_used_id``: what this supplier's latest bill was for. */
export const expenseAccountsSchema = z.object({
  items: z.array(expenseAccountSchema),
  default_account: expenseAccountSchema.nullable(),
  last_used_id: z.number().nullable(),
});
export type ExpenseAccounts = z.infer<typeof expenseAccountsSchema>;
export const expenseAccountsEnvelope = apiEnvelope(expenseAccountsSchema);

export const billDetailSchema = billRowSchema.extend({
  notes: z.string().nullish(),
  supplier_snapshot: snapshotSchema.nullish(),
  subtotal: decimalString,
  discount_amount: decimalString,
  void_reason: z.string().nullish(),
  issued_at: z.string().nullish(),
  voided_at: z.string().nullish(),
  items: z.array(
    z.object({
      id: z.number(),
      line_no: z.number(),
      purchase_order_item_id: z.number().nullish(),
      product_id: z.number().nullish(),
      expense_account: expenseAccountSchema.nullish(),
      description: z.string(),
      quantity: decimalString,
      unit_price: decimalString,
      line_total: decimalString,
      ...lineUnitFields,
    }),
  ),
  payments: z.array(
    z.object({
      id: z.number(),
      voucher_number: z.string(),
      status: z.string(),
      paid_date: z.string().nullish(),
      method: z.string(),
      amount: decimalString,
      wht_amount: decimalString,
    }),
  ),
});
export type BillDetail = z.infer<typeof billDetailSchema>;
export const billDetailEnvelope = apiEnvelope(billDetailSchema);

export const poLinesSchema = z.object({
  purchase_order_id: z.number(),
  po_number: z.string().nullish(),
  status: z.string().nullish(),
  supplier_id: z.number().nullish(),
  supplier_name: z.string().nullish(),
  credit_term_days: z.number().nullish(),
  lines: z.array(
    z.object({
      purchase_order_item_id: z.number(),
      product_id: z.number(),
      sku: z.string().nullish(),
      description: z.string(),
      ordered_quantity: decimalString,
      received_quantity: decimalString,
      billed_quantity: decimalString,
      billable_quantity: decimalString,
      unit_price: decimalString,
      ...lineUnitFields,
    }),
  ),
});
export type PoLines = z.infer<typeof poLinesSchema>;
export const poLinesEnvelope = apiEnvelope(poLinesSchema);

export const billablePosSchema = z.object({
  items: z.array(
    z.object({
      id: z.number(),
      po_number: z.string().nullish(),
      status: z.string(),
      created_at: z.string().nullish(),
      billable_amount: decimalString,
    }),
  ),
});
export type BillablePos = z.infer<typeof billablePosSchema>;
export const billablePosEnvelope = apiEnvelope(billablePosSchema);

/* ---------------- vouchers ---------------- */

export const voucherRowSchema = z.object({
  id: z.number(),
  voucher_number: z.string(),
  status: z.string(),
  supplier_id: z.number(),
  supplier_name: z.string().nullish(),
  paid_date: z.string().nullish(),
  method: z.string(),
  reference: z.string().nullish(),
  amount_total: decimalString,
  wht_total: decimalString,
  settled_total: decimalString,
  created_at: z.string().nullish(),
  attachment_count: attachmentCount,
});
export type VoucherRow = z.infer<typeof voucherRowSchema>;
export const voucherListEnvelope = apiEnvelope(paginated(voucherRowSchema));

export const voucherDetailSchema = voucherRowSchema.extend({
  notes: z.string().nullish(),
  supplier_snapshot: snapshotSchema.nullish(),
  seller_snapshot: snapshotSchema.nullish(),
  void_reason: z.string().nullish(),
  voided_at: z.string().nullish(),
  allocations: z.array(
    z.object({
      id: z.number(),
      line_no: z.number(),
      supplier_bill_id: z.number(),
      bill_number: z.string().nullish(),
      supplier_invoice_no: z.string().nullish(),
      bill_total: decimalString.nullish(),
      amount: decimalString,
      wht_amount: decimalString,
      wht_certificate_no: z.string().nullish(),
    }),
  ),
  voucher_created: z.boolean().optional(),
});
export type VoucherDetail = z.infer<typeof voucherDetailSchema>;
export const voucherDetailEnvelope = apiEnvelope(voucherDetailSchema);

/* ---------------- AP aging ---------------- */

const apAmounts = {
  not_due: decimalString,
  days_1_30: decimalString,
  days_31_60: decimalString,
  days_61_90: decimalString,
  days_over_90: decimalString,
  total: decimalString,
  bill_count: z.number(),
};
export const apAgingSchema = z.object({
  as_of: z.string(),
  buckets: z.array(z.enum(AGING_BUCKETS)),
  rows: z.array(
    z.object({
      supplier_id: z.number(),
      supplier_name: z.string().nullish(),
      oldest_due_date: z.string().nullish(),
      ...apAmounts,
    }),
  ),
  totals: z.object(apAmounts),
});
export type ApAging = z.infer<typeof apAgingSchema>;
export const apAgingEnvelope = apiEnvelope(apAgingSchema);

/* ---------------- forms ---------------- */

const MONEY_RE = /^\d{1,12}(\.\d{1,2})?$/;
const QTY_RE = /^\d{1,15}(\.\d{1,3})?$/;
const money = (v: string | undefined) => (!v || v.trim() === "" ? "0" : v.trim());
const validMoney = (v: string | undefined) => !v || v.trim() === "" || MONEY_RE.test(v.trim());
const moneyField = z.string().refine(validMoney, "Enter an amount like 100.50");

export const billLineInput = z
  .object({
    purchase_order_item_id: z.number().int().positive().nullable(),
    product_id: z.number().int().positive().nullable(),
    /** Lines without a product only; null = the default expense account. */
    expense_account_id: z.number().int().positive().nullable(),
    description: z.string().trim().max(300, "Description must be 300 characters or fewer"),
    quantity: z.string().trim().refine((v) => QTY_RE.test(v) && Number(v) > 0, "Enter a quantity above 0"),
    unit_price: z.string().trim().refine((v) => MONEY_RE.test(v), "Enter a price like 100.50"),
    /** Received and not yet billed (PO lines only); used to warn before the server does. */
    max_quantity: z.string().nullable(),
    /** The unit of the order line: `unit_price` is for one of it, `quantity` stays in base units. */
    unit: z.custom<LineUnit | null>().optional(),
  })
  .refine((l) => l.purchase_order_item_id !== null || l.product_id !== null || l.description !== "", {
    message: "Enter a description",
    path: ["description"],
  })
  .refine(
    (l) => l.max_quantity === null || !QTY_RE.test(l.quantity) || compareDecimals(l.quantity, l.max_quantity) <= 0,
    { message: "More than received and not yet billed", path: ["quantity"] },
  );

export const billFormInput = z.object({
  supplier_id: z.number().int().positive("Choose a supplier"),
  purchase_order_id: z.number().int().positive().nullable(),
  supplier_invoice_no: z.string().trim().max(50, "Invoice number must be 50 characters or fewer"),
  supplier_invoice_date: z.string().refine((v) => v === "" || /^\d{4}-\d{2}-\d{2}$/.test(v), "Enter a date"),
  credit_days: z.string().trim().refine((v) => v === "" || (/^\d{1,3}$/.test(v) && Number(v) <= 365), "0 to 365 days"),
  discount_amount: moneyField,
  vat_amount: moneyField,
  notes: z.string().trim().max(2000, "Notes must be 2000 characters or fewer"),
  items: z.array(billLineInput).min(1, "Add at least one line"),
});
export type BillForm = z.infer<typeof billFormInput>;

/** Exact 2-dp line total (quantity in base units, price for `unitFactor` of them), half up like the server. */
export function lineTotal(quantity: string, unitPrice: string, unitFactor = "1"): string {
  if (!QTY_RE.test(quantity.trim()) || !MONEY_RE.test(unitPrice.trim())) return "0.00";
  return divideDecimals(multiplyDecimals(quantity, unitPrice), unitFactor, 2);
}

/** Preview of the bill total the server will compute. */
export function billPreview(form: Pick<BillForm, "items" | "discount_amount" | "vat_amount">) {
  const subtotal = form.items.reduce((sum, l) => addMoney(sum, lineTotal(l.quantity ?? "", l.unit_price ?? "", l.unit?.unit_factor ?? undefined)), "0.00");
  const withVat = addMoney(subtotal, money(form.vat_amount));
  const discount = money(form.discount_amount);
  const total = validMoney(form.discount_amount) ? subtractMoney(withVat, discount) : withVat;
  return { subtotal, total };
}

function subtractMoney(a: string, b: string): string {
  const cents = (v: string) => {
    const [i, f = ""] = v.split(".");
    return BigInt(i || "0") * 100n + BigInt((f + "00").slice(0, 2));
  };
  const c = cents(a) - cents(b);
  const sign = c < 0n ? "-" : "";
  const abs = c < 0n ? -c : c;
  return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
}

export function toBillPayload(form: BillForm) {
  return {
    supplier_id: form.supplier_id,
    purchase_order_id: form.purchase_order_id,
    supplier_invoice_no: form.supplier_invoice_no || null,
    supplier_invoice_date: form.supplier_invoice_date || null,
    credit_days: form.credit_days === "" ? null : Number(form.credit_days),
    discount_amount: money(form.discount_amount),
    vat_amount: money(form.vat_amount),
    notes: form.notes || null,
    items: form.items.map((l) => ({
      purchase_order_item_id: l.purchase_order_item_id,
      product_id: l.product_id,
      expense_account_id: l.expense_account_id,
      description: l.description || null,
      quantity: l.quantity,
      unit_price: l.unit_price,
      // the server takes the unit of an order line from the order
      ...(l.product_id !== null && l.purchase_order_item_id === null && l.unit?.unit_id
        ? { unit_id: l.unit.unit_id, unit_factor: l.unit.unit_factor }
        : {}),
    })),
  };
}
export type BillPayload = ReturnType<typeof toBillPayload>;

export const voucherFormInput = z
  .object({
    supplier_id: z.number().int().positive("Choose a supplier"),
    paid_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date"),
    method: z.enum(PAYMENT_METHODS),
    reference: z.string().trim().max(100, "Reference must be 100 characters or fewer").optional(),
    notes: z.string().trim().max(2000, "Notes must be 2000 characters or fewer").optional(),
    lines: z.array(
      z
        .object({
          supplier_bill_id: z.number().int().positive(),
          balance: z.string(),
          amount: moneyField,
          wht_amount: moneyField,
          wht_certificate_no: z.string().trim().max(50, "Certificate number must be 50 characters or fewer").optional(),
        })
        .refine(
          (l) =>
            !validMoney(l.amount) ||
            !validMoney(l.wht_amount) ||
            compareDecimals(addMoney(money(l.amount), money(l.wht_amount)), l.balance) <= 0,
          { message: "More than the balance", path: ["amount"] },
        ),
    ),
  })
  .refine(
    (f) => f.lines.some((l) => validMoney(l.amount) && validMoney(l.wht_amount) && Number(money(l.amount)) + Number(money(l.wht_amount)) > 0),
    { message: "Enter an amount for at least one bill", path: ["lines"] },
  );
export type VoucherForm = z.infer<typeof voucherFormInput>;

export function toVoucherPayload(form: VoucherForm, clientRequestId: string) {
  return {
    supplier_id: form.supplier_id,
    paid_date: form.paid_date,
    method: form.method,
    reference: form.reference ? form.reference : null,
    notes: form.notes ? form.notes : null,
    client_request_id: clientRequestId,
    allocations: form.lines
      .filter((l) => Number(money(l.amount)) + Number(money(l.wht_amount)) > 0)
      .map((l) => ({
        supplier_bill_id: l.supplier_bill_id,
        amount: money(l.amount),
        wht_amount: money(l.wht_amount),
        wht_certificate_no: l.wht_certificate_no ? l.wht_certificate_no : null,
      })),
  };
}
/** ``bank_transaction_id``: the bank transaction this money is; saving matches the two. */
export type VoucherPayload = ReturnType<typeof toVoucherPayload> & { bank_transaction_id?: number };

/** What each status allows (backend is authoritative; this only decides what to show). */
export function billActions(status: string, hasIssuedVoucher: boolean, balanceLeft: boolean) {
  const s = status.toUpperCase();
  return {
    edit: s === "DRAFT",
    remove: s === "DRAFT",
    issue: s === "DRAFT",
    void: s === "ISSUED" && !hasIssuedVoucher,
    pay: s === "ISSUED" && balanceLeft,
  };
}

export function voucherActions(status: string) {
  return { void: status.toUpperCase() === "ISSUED", pdf: true };
}

/** Bill list tab -> list query (payment filter or status). */
export function billTabQuery(tab: string): { status?: string; payment?: "open" | "paid" } {
  if (tab === "OPEN") return { payment: "open" };
  if (tab === "PAID") return { payment: "paid" };
  if (tab === "all") return {};
  return { status: tab };
}
