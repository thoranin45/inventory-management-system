"use client";

import * as React from "react";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";

import { accountName } from "@/components/gl/parts";
import { Button } from "@/components/ui/button";
import type { ComboboxItem } from "@/components/ui/combobox";
import { Drawer, DrawerContent, DrawerFooter } from "@/components/ui/drawer";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { DateInput } from "@/components/ui/date-input";
import { Select } from "@/components/ui/select";
import { ActionError } from "@/components/orders/order-dialog-parts";
import { errorText, Field, inputCls } from "@/components/invoices/doc-parts";
import { BigUnitEntry } from "@/components/stock/big-unit-entry";
import { isApiError } from "@/lib/api/errors";
import {
  billFormInput,
  billPreview,
  lineTotal,
  toBillPayload,
  type BillDetail,
  type BillForm,
  type ExpenseAccounts,
  type PoLines,
} from "@/lib/api/schemas/payables";
import { unitsOfLine, type LineUnit } from "@/lib/api/schemas/units";
import { businessToday, thaiDateHint } from "@/lib/business-date";
import { formatMoney } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { useBillablePos, useExpenseAccounts, usePoLines, useSaveBillDraft } from "@/lib/query/payables";
import { SupplierPicker } from "./payables-parts";

type Line = BillForm["items"][number];

/** The unit a stored line was written in; the price is for one of it, the quantity stays in the base unit. */
const unitOf = ({ unit_id, unit_name, unit_factor, base_unit_name }: LineUnit): LineUnit => ({ unit_id, unit_name, unit_factor, base_unit_name });

const freeLine = (expenseAccountId: number | null): Line => ({
  purchase_order_item_id: null,
  product_id: null,
  expense_account_id: expenseAccountId,
  description: "",
  quantity: "1",
  unit_price: "",
  max_quantity: null,
});

/** The lines a new form starts with: the draft's own lines, or what is left to bill on the PO. */
function startingLines(draft: BillDetail | null, poId: number | null, po: PoLines | null, lastExpense: number | null): Line[] {
  const billable = new Map((po?.lines ?? []).map((l) => [l.purchase_order_item_id, l]));
  if (draft && (draft.purchase_order_id ?? null) === poId) {
    return draft.items.map((i) => ({
      purchase_order_item_id: i.purchase_order_item_id ?? null,
      product_id: i.product_id ?? null,
      expense_account_id: i.expense_account?.id ?? null,
      description: i.description,
      quantity: i.quantity,
      unit_price: i.unit_price,
      unit: unitOf(i),
      max_quantity: i.purchase_order_item_id ? (billable.get(i.purchase_order_item_id)?.billable_quantity ?? null) : null,
    }));
  }
  if (po) {
    return po.lines
      .filter((l) => Number(l.billable_quantity) > 0)
      .map((l) => ({
        purchase_order_item_id: l.purchase_order_item_id,
        product_id: l.product_id,
        expense_account_id: null,
        description: l.description,
        quantity: l.billable_quantity,
        unit_price: l.unit_price,
        unit: unitOf(l),
        max_quantity: l.billable_quantity,
      }));
  }
  return [freeLine(lastExpense)];
}

/** What a line without a product is a cost of, in the names of the chart of accounts. */
function ExpenseField({ id, value, onChange, accounts, draft }: {
  id: string;
  value: number | null;
  onChange: (id: number | null) => void;
  accounts: ExpenseAccounts;
  draft: BillDetail | null;
}) {
  const { t, locale } = useI18n();
  const gone =
    value === null || accounts.items.some((a) => a.id === value)
      ? null
      : draft?.items.find((i) => i.expense_account?.id === value)?.expense_account;
  return (
    <Field label={t("payables.expense")} hint={gone ? t("payables.expenseGone") : t("payables.expenseHint")} htmlFor={id}>
      <Select
        id={id}
        value={value === null ? "" : String(value)}
        onChange={(v) => onChange(v ? Number(v) : null)}
        options={[
          {
            value: "",
            label: accounts.default_account
              ? t("payables.expenseDefault", { name: accountName(accounts.default_account, locale) })
              : t("payables.expenseNone"),
          },
          ...(gone ? [{ value: String(gone.id), code: gone.code, label: accountName(gone, locale), disabled: true }] : []),
          ...accounts.items.map((a) => ({
            value: String(a.id),
            code: a.code,
            label: a.account_type === "ASSET" ? t("payables.expenseAsset", { name: accountName(a, locale) }) : accountName(a, locale),
          })),
        ]}
      />
    </Field>
  );
}

function LinesForm({ supplierId, poId, po, expenses, draft, onCancel, onSaved }: {
  supplierId: number;
  poId: number | null;
  po: PoLines | null;
  /** null when they could not be loaded: the bill can still be saved, and a draft keeps its choices */
  expenses: ExpenseAccounts | null;
  draft: BillDetail | null;
  onCancel: () => void;
  onSaved: (bill: BillDetail) => void;
}) {
  const { t, locale } = useI18n();
  const save = useSaveBillDraft();
  const { control, register, handleSubmit, formState, setValue } = useForm<BillForm>({
    resolver: zodResolver(billFormInput),
    defaultValues: {
      supplier_id: supplierId,
      purchase_order_id: poId,
      supplier_invoice_no: draft?.supplier_invoice_no ?? "",
      supplier_invoice_date: draft?.supplier_invoice_date ?? "",
      credit_days: draft ? String(draft.credit_days) : "",
      discount_amount: draft && draft.discount_amount !== "0.00" ? draft.discount_amount : "",
      vat_amount: draft && draft.vat_amount !== "0.00" ? draft.vat_amount : "",
      notes: draft?.notes ?? "",
      items: startingLines(draft, poId, po, expenses?.last_used_id ?? null),
    },
  });
  const { fields, append, remove } = useFieldArray({ control, name: "items" });
  const watched = useWatch({ control }) as Partial<BillForm>;
  const items = (watched.items ?? []) as Line[];
  const preview = billPreview({
    items,
    discount_amount: watched.discount_amount ?? "",
    vat_amount: watched.vat_amount ?? "",
  });
  const errors = formState.errors;
  const withUnit = (label: string, unit: string | null | undefined) => (unit ? t("lineUnit.inUnit", { label, unit }) : label);

  const onSubmit = (values: BillForm) =>
    save.mutate(
      { id: draft?.id ?? null, payload: toBillPayload(values) },
      {
        onSuccess: (data) => {
          toast.success(t("payables.savedToast"));
          onSaved(data);
        },
        onError: (error) => toast.error(t("payables.saveFailed"), { description: errorText(error, t("sales.somethingWrong")).message }),
      },
    );
  const apiErr = save.isError && isApiError(save.error) ? save.error : null;

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="wc-form flex flex-col gap-4" noValidate aria-label={t("payables.billFormLabel")}>
      <div className="grid grid-cols-2 gap-x-6 gap-y-3">
        <Field label={t("payables.supplierInvoiceNo")} hint={t("payables.supplierInvoiceNoHint")} error={errors.supplier_invoice_no?.message} htmlFor="bl-inv-no">
          <input id="bl-inv-no" className={inputCls} maxLength={50} autoComplete="off" {...register("supplier_invoice_no")} />
        </Field>
        <Field label={t("payables.supplierInvoiceDate")} hint={thaiDateHint(watched.supplier_invoice_date, locale)} error={errors.supplier_invoice_date?.message} htmlFor="bl-inv-date">
          <Controller
            control={control}
            name="supplier_invoice_date"
            render={({ field }) => (
              <DateInput id="bl-inv-date" value={field.value ?? ""} onChange={field.onChange} onBlur={field.onBlur} max={businessToday()} />
            )}
          />
        </Field>
      </div>
      <Field label={t("payables.creditDays")} hint={t("payables.creditDaysHint")} error={errors.credit_days?.message} htmlFor="bl-credit">
        <input id="bl-credit" inputMode="numeric" className={inputCls} placeholder={po?.credit_term_days != null ? String(po.credit_term_days) : ""} {...register("credit_days")} />
      </Field>

      <section className="flex flex-col gap-2" aria-label={t("payables.lines")}>
        <h3 className="wc-section-label">{t("payables.lines")}</h3>
        {fields.map((f, i) => {
          const line = items[i];
          const lineErr = errors.items?.[i];
          const fromPo = line?.purchase_order_item_id != null;
          const showExpense = expenses !== null && expenses.items.length > 0 && !fromPo && line?.product_id == null;
          return (
            <fieldset key={f.id} className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border)] p-3">
              <legend className="px-1 text-[12px] font-semibold">{t("payables.lineN", { n: i + 1 })}</legend>
              {fromPo ? (
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-[13px]">
                  <span className="font-medium">{line?.description}</span>
                  {line?.max_quantity != null ? (
                    <span className="text-[12px] text-[var(--muted)]">{t("payables.leftToBill", { qty: [line.max_quantity, line.unit?.base_unit_name].filter(Boolean).join(" ") })}</span>
                  ) : null}
                </div>
              ) : (
                <Field label={t("payables.description")} error={lineErr?.description?.message} htmlFor={`bl-desc-${i}`}>
                  <input id={`bl-desc-${i}`} className={inputCls} maxLength={300} {...register(`items.${i}.description`)} />
                </Field>
              )}
              {showExpense ? (
                <Controller
                  control={control}
                  name={`items.${i}.expense_account_id`}
                  render={({ field }) => (
                    <ExpenseField id={`bl-expense-${i}`} value={field.value} onChange={field.onChange} accounts={expenses} draft={draft} />
                  )}
                />
              ) : null}
              <div className="grid grid-cols-2 gap-3">
                <Field label={withUnit(t("payables.quantity"), line?.unit?.base_unit_name)} error={lineErr?.quantity?.message} htmlFor={`bl-qty-${i}`}>
                  <input id={`bl-qty-${i}`} inputMode="decimal" className={inputCls} {...register(`items.${i}.quantity`)} />
                </Field>
                <Field label={withUnit(t("payables.unitPrice"), line?.unit?.unit_name)} error={lineErr?.unit_price?.message} htmlFor={`bl-price-${i}`}>
                  <input id={`bl-price-${i}`} inputMode="decimal" placeholder="0.00" className={inputCls} {...register(`items.${i}.unit_price`)} />
                </Field>
              </div>
              <BigUnitEntry
                id={`bl-qty-${i}`}
                units={unitsOfLine(line?.unit)}
                base={line?.unit?.base_unit_name}
                value={line?.quantity ?? ""}
                onChange={(v) => setValue(`items.${i}.quantity`, v, { shouldValidate: formState.isSubmitted, shouldDirty: true })}
              />
              <div className="flex items-center justify-between text-[12px] text-[var(--muted)]">
                <span>
                  {t("payables.lineTotal")} <MoneyDisplay value={lineTotal(line?.quantity ?? "", line?.unit_price ?? "", line?.unit?.unit_factor ?? undefined)} className="font-semibold text-[var(--foreground)]" />
                </span>
                {fields.length > 1 ? (
                  <Button variant="ghost" onClick={() => remove(i)} aria-label={t("payables.removeLine", { n: i + 1 })}>
                    <Trash2 aria-hidden className="h-4 w-4" />
                  </Button>
                ) : null}
              </div>
            </fieldset>
          );
        })}
        {errors.items?.message || errors.items?.root?.message ? (
          <p className="text-[12px] text-[var(--danger)]">{t("payables.addALine")}</p>
        ) : null}
        <div>
          <Button variant="secondary" onClick={() => append(freeLine(expenses?.last_used_id ?? null))} disabled={fields.length >= 200}>
            {t("payables.addLine")}
          </Button>
        </div>
      </section>

      <div className="grid grid-cols-2 gap-x-6 gap-y-3">
        <Field label={t("payables.discount")} error={errors.discount_amount?.message} htmlFor="bl-discount">
          <input id="bl-discount" inputMode="decimal" placeholder="0.00" className={inputCls} {...register("discount_amount")} />
        </Field>
        <Field label={t("payables.vat")} hint={t("payables.vatHint")} error={errors.vat_amount?.message} htmlFor="bl-vat">
          <input id="bl-vat" inputMode="decimal" placeholder="0.00" className={inputCls} {...register("vat_amount")} />
        </Field>
      </div>
      <Field label={t("payments.notes")} error={errors.notes?.message} htmlFor="bl-notes">
        <textarea id="bl-notes" className={`${inputCls} min-h-[64px] py-2`} {...register("notes")} />
      </Field>

      <section aria-label={t("payables.totalPreview")} className="wc-form-total rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface-sunken)] p-3 text-[13px]">
        <div className="flex items-baseline justify-between text-[var(--muted)]">
          <span>{t("payables.subtotal")}</span>
          <MoneyDisplay value={preview.subtotal} />
        </div>
        <div className="flex items-baseline justify-between">
          <span className="font-semibold">{t("payables.totalPreview")}</span>
          <MoneyDisplay value={preview.total} className="text-[15px] font-semibold" />
        </div>
        <p className="mt-1 text-[12px] text-[var(--muted)]">{t("payables.draftNote")}</p>
      </section>

      {apiErr ? <ActionError message={apiErr.userMessage} requestId={apiErr.requestId} /> : null}
      <DrawerFooter>
        <Button variant="ghost" onClick={onCancel}>{t("orders.cancel")}</Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending ? t("masterData.saving") : t("payables.saveDraft")}
        </Button>
      </DrawerFooter>
    </form>
  );
}

/** A new bill for one purchase order, from that order's page. */
export type BillPreset = { supplierId: number; supplierName: string | null; purchaseOrderId: number };

/** Picks the purchase order (optional), then mounts the lines form once its lines are known. */
function PoStep({ supplierId, draft, purchaseOrderId, onCancel, onSaved }: {
  supplierId: number;
  draft: BillDetail | null;
  /** the order to start from */
  purchaseOrderId: number | null;
  onCancel: () => void;
  onSaved: (bill: BillDetail) => void;
}) {
  const t = useT();
  const billable = useBillablePos(supplierId);
  const expenses = useExpenseAccounts(supplierId);
  const [poId, setPoId] = React.useState<number | null>(draft?.purchase_order_id ?? purchaseOrderId);
  const lines = usePoLines(poId, draft?.id ?? null);

  const options = billable.data?.items ?? [];
  const draftPo =
    draft?.purchase_order_id && !options.some((p) => p.id === draft.purchase_order_id)
      ? { id: draft.purchase_order_id, po_number: draft.po_number ?? `#${draft.purchase_order_id}` }
      : null;

  return (
    <div className="flex flex-col gap-4">
      {billable.isLoading ? (
        <LoadingState label={t("payables.loadingPos")} />
      ) : billable.isError ? (
        <ErrorState error={billable.error} onRetry={() => void billable.refetch()} />
      ) : (
        <Field label={t("payables.purchaseOrder")} hint={t("payables.purchaseOrderHint")} htmlFor="bl-po">
          <Select
            id="bl-po"
            value={poId === null ? "" : String(poId)}
            onChange={(v) => setPoId(v ? Number(v) : null)}
            options={[
              { value: "", label: t("payables.noPo") },
              ...(draftPo ? [{ value: String(draftPo.id), label: draftPo.po_number }] : []),
              ...options.map((p) => ({
                value: String(p.id),
                label: t("payables.poOption", { number: p.po_number ?? `#${p.id}`, amount: formatMoney(p.billable_amount) }),
              })),
            ]}
          />
        </Field>
      )}
      {poId !== null && lines.isLoading ? (
        <LoadingState label={t("payables.loadingPoLines")} />
      ) : poId !== null && (lines.isError || !lines.data) ? (
        <ErrorState error={lines.error} onRetry={() => void lines.refetch()} />
      ) : expenses.isLoading ? (
        <LoadingState label={t("payables.loadingExpenses")} />
      ) : (
        <LinesForm
          key={poId ?? "none"}
          supplierId={supplierId}
          poId={poId}
          po={poId !== null ? (lines.data ?? null) : null}
          expenses={expenses.data ?? null}
          draft={draft}
          onCancel={onCancel}
          onSaved={onSaved}
        />
      )}
    </div>
  );
}

function FormBody({ draft, preset, onCancel, onSaved }: {
  draft: BillDetail | null;
  preset: BillPreset | null;
  onCancel: () => void;
  onSaved: (bill: BillDetail) => void;
}) {
  const t = useT();
  const [supplier, setSupplier] = React.useState<ComboboxItem | null>(
    draft
      ? { id: draft.supplier_id, label: draft.supplier_name ?? `#${draft.supplier_id}` }
      : preset
        ? { id: preset.supplierId, label: preset.supplierName ?? `#${preset.supplierId}` }
        : null,
  );
  return (
    <div className="flex flex-col gap-4">
      {draft ? (
        <p className="text-[13px]">
          <span className="text-[var(--muted)]">{t("payables.supplier")}: </span>
          <span className="font-medium">{supplier?.label}</span>
        </p>
      ) : (
        <SupplierPicker id="bl-supplier" value={supplier} onPick={setSupplier} />
      )}
      {supplier === null ? null : (
        <PoStep
          key={supplier.id}
          supplierId={supplier.id}
          draft={draft}
          purchaseOrderId={preset && supplier.id === preset.supplierId ? preset.purchaseOrderId : null}
          onCancel={onCancel}
          onSaved={onSaved}
        />
      )}
    </div>
  );
}

/** F4b: new or edited supplier-bill draft. Mounted only while open. */
export function BillFormDrawer({ open, onOpenChange, draft, preset = null, onSaved }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  draft: BillDetail | null;
  preset?: BillPreset | null;
  onSaved: (bill: BillDetail) => void;
}) {
  const t = useT();
  const title = draft ? t("payables.editTitle", { id: draft.id }) : t("payables.newBillTitle");
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent title={title}>
        {open ? <FormBody draft={draft} preset={preset} onCancel={() => onOpenChange(false)} onSaved={onSaved} /> : null}
      </DrawerContent>
    </Drawer>
  );
}
