"use client";

import * as React from "react";
import { FormProvider, useFieldArray, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";

import { DocLink, DocTrail } from "@/components/document-page/doc-trail";
import { linkedNumber } from "@/components/document-page/kinds";
import { LedgerSection } from "@/components/gl/ledger-section";
import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { LineQuantityPrice } from "@/components/orders/unit-quantity";
import { Banner, ErrorState, LoadingState } from "@/components/ui/states";
import { ActionError } from "@/components/orders/order-dialog-parts";
import { isApiError } from "@/lib/api/errors";
import {
  invoiceActions,
  invoiceDraftInput,
  toInvoicePayload,
  type InvoiceDetail,
  type InvoiceDraftForm,
} from "@/lib/api/schemas/invoices";
import { sumDecimals } from "@/lib/decimal";
import { costIncomplete, type CostSummary } from "@/lib/api/schemas/costing";
import { businessDayAndTime, formatDocDate, formatMoney } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import {
  useDeleteInvoiceDraft,
  useInvoice,
  useInvoiceAction,
  useSaveInvoiceDraft,
} from "@/lib/query/invoices";
import { methodLabel, PaymentStatusBadge } from "@/components/payments/payment-parts";
import { CHARGE_LABEL, ChargeLines, chargePreview, discountedLinePreview } from "./charge-lines";
import { ConfirmAction, errorText, Field, FinanceStatusBadge, inputCls, Row, Section, vatRegistered } from "./doc-parts";
import { DocPreview, previewLabel, previewVersion } from "@/components/documents/doc-preview";
import { EmailDocumentButton } from "@/components/integrations/document-email";
import { LineDocumentButton } from "@/components/integrations/line-document";
import { canEmail, canSendLine } from "@/lib/api/schemas/integrations";

function DraftEditor({ invoice, onDone }: { invoice: InvoiceDetail; onDone: () => void }) {
  const t = useT();
  const save = useSaveInvoiceDraft();
  const products = invoice.items.filter((i) => i.item_type === "PRODUCT");
  const form = useForm<InvoiceDraftForm>({
    resolver: zodResolver(invoiceDraftInput),
    defaultValues: {
      credit_days: invoice.credit_days,
      notes: invoice.notes ?? "",
      items: products.map((i) => ({
        line_no: i.line_no,
        discount_amount: i.discount_amount === "0.00" ? "" : i.discount_amount,
        description: i.description,
      })),
      charges: invoice.items.flatMap((i) =>
        i.item_type === "PRODUCT"
          ? []
          : [{
              item_type: i.item_type,
              description: i.description,
              quantity: i.quantity.replace(/\.0+$/, ""),
              unit_price: i.unit_price,
              discount_amount: i.discount_amount === "0.00" ? "" : i.discount_amount,
            }],
      ),
    },
  });
  const { control, register, handleSubmit, formState } = form;
  const { fields } = useFieldArray({ control, name: "items" });
  const watched = useWatch({ control, name: "items" }) ?? [];
  const charges = useWatch({ control, name: "charges" }) ?? [];
  const total = sumDecimals([
    ...products.map((item, i) => discountedLinePreview(item.quantity, item.unit_price, watched[i]?.discount_amount ?? "", item.unit_factor)),
    ...charges.map(chargePreview),
  ]);
  const errors = formState.errors;
  // UAT U9: lines are before VAT; say so instead of presenting them as the invoice total.
  const vatOn = vatRegistered(invoice.seller_snapshot, invoice.vat_amount);

  const onSubmit = (values: InvoiceDraftForm) =>
    save.mutate(
      { id: invoice.id, payload: toInvoicePayload(values) },
      {
        onSuccess: () => {
          toast.success(t("invoices.savedToast"));
          onDone();
        },
        onError: (error) => toast.error(t("invoices.saveFailed"), { description: errorText(error, t("sales.somethingWrong")).message }),
      },
    );
  const apiErr = save.isError && isApiError(save.error) ? save.error : null;

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="wc-form flex flex-col gap-4" noValidate aria-label={t("invoices.editTitle")}>
      {fields.map((f, i) => {
        const item = products[i];
        return (
          <fieldset key={f.id} className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border)] p-3">
            <legend className="px-1 text-[12px] font-semibold text-[var(--muted)]">
              {item.line_no}. <LineQuantityPrice item={item} />
            </legend>
            <Field label={t("invoices.description")} hint={t("invoices.descriptionHint")} error={errors.items?.[i]?.description?.message} htmlFor={`inv-desc-${i}`}>
              <input id={`inv-desc-${i}`} className={inputCls} maxLength={300} {...register(`items.${i}.description`)} />
            </Field>
            <div className="grid grid-cols-2 items-end gap-3">
              <Field label={t("invoices.discount")} hint={t("invoices.discountHint")} error={errors.items?.[i]?.discount_amount?.message} htmlFor={`inv-disc-${i}`}>
                <input id={`inv-disc-${i}`} inputMode="decimal" className={inputCls} placeholder="0.00" {...register(`items.${i}.discount_amount`)} />
              </Field>
              <div className="pb-2 text-right text-[13px]">
                <MoneyDisplay value={discountedLinePreview(item.quantity, item.unit_price, watched[i]?.discount_amount ?? "", item.unit_factor)} className="font-semibold" />
              </div>
            </div>
          </fieldset>
        );
      })}

      <FormProvider {...form}>
        <ChargeLines firstNumber={Math.max(0, ...products.map((i) => i.line_no)) + 1} required={products.length === 0} />
      </FormProvider>

      <Field label={t("invoices.creditDays")} hint={t("invoices.creditDaysHint")} error={errors.credit_days?.message} htmlFor="inv-credit">
        <input id="inv-credit" inputMode="numeric" className={inputCls} {...register("credit_days", { valueAsNumber: true })} />
      </Field>
      <Field label={t("invoices.notes")} error={errors.notes?.message} htmlFor="inv-notes">
        <textarea id="inv-notes" className={`${inputCls} min-h-[76px] py-2`} {...register("notes")} />
      </Field>

      <section aria-label={t("invoices.totalPreview")} className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface-sunken)] p-3 text-[13px]">
        <div className="flex items-baseline justify-between">
          <span className="font-semibold">{t(vatOn ? "invoices.totalPreviewExVat" : "invoices.totalPreview")}</span>
          <MoneyDisplay value={total} className="text-[15px] font-semibold" />
        </div>
        <p className="mt-1 text-[12px] text-[var(--muted)]">{t(vatOn ? "invoices.previewNoteVat" : "invoices.previewNote")}</p>
      </section>

      {apiErr ? <ActionError message={apiErr.userMessage} requestId={apiErr.requestId} /> : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>{t("orders.cancel")}</Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending ? t("masterData.saving") : t("invoices.saveDraft")}
        </Button>
      </div>
    </form>
  );
}

type Pending = "issue" | "void" | "delete" | null;

function InvoiceActions({ invoice, onEdit, onAdjust, onRecordPayment, onDeleted }: {
  invoice: InvoiceDetail;
  onEdit: () => void;
  onAdjust: (invoice: InvoiceDetail) => void;
  onRecordPayment: (invoice: InvoiceDetail) => void;
  onDeleted: () => void;
}) {
  const t = useT();
  const hasIssuedAdjustment = invoice.adjustments.some((a) => a.status === "ISSUED");
  const hasIssuedReceipt = (invoice.payments ?? []).some((p) => p.status === "ISSUED");
  const balanceLeft = Number(invoice.balance) > 0;
  const allowed = invoiceActions(invoice.status, hasIssuedAdjustment, hasIssuedReceipt, balanceLeft);
  const action = useInvoiceAction();
  const del = useDeleteInvoiceDraft();
  const [pending, setPending] = React.useState<Pending>(null);
  const ref = invoice.invoice_number ?? t("invoices.draftRef", { id: invoice.id });

  const confirm = (reason: string) => {
    if (pending === "delete") {
      del.mutate(invoice.id, {
        onSuccess: () => {
          setPending(null);
          toast.success(t("invoices.deletedToast"));
          onDeleted();
        },
      });
      return;
    }
    if (!pending) return;
    action.mutate(
      { id: invoice.id, action: pending, reason: pending === "void" ? reason : undefined },
      {
        onSuccess: (data) => {
          setPending(null);
          toast.success(t(pending === "issue" ? "invoices.issuedToast" : "invoices.voidedToast", { number: data.invoice_number ?? "" }));
        },
        onError: (error) => toast.error(t("invoices.actionFailed"), { description: errorText(error, t("sales.somethingWrong")).message }),
      },
    );
  };
  const mutationError = pending === "delete" ? del.error : action.error;
  const failed = pending === "delete" ? del.isError : action.isError;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {allowed.issue ? <Button variant="primary" onClick={() => setPending("issue")}>{t("invoices.issue")}</Button> : null}
        {allowed.pay ? <Button variant="primary" onClick={() => onRecordPayment(invoice)}>{t("payments.recordPayment")}</Button> : null}
        {allowed.edit ? <Button variant="secondary" onClick={onEdit}>{t("invoices.edit")}</Button> : null}
        {allowed.adjust ? <Button variant="secondary" onClick={() => onAdjust(invoice)}>{t("invoices.newAdjustment")}</Button> : null}
        <DocPreview
          docs={[
            {
              key: `inv-${invoice.id}`,
              label: previewLabel(t, "invoice", invoice.invoice_number),
              path: `/api/bff/invoices/${invoice.id}/pdf`,
              version: previewVersion(invoice.status, invoice.updated_at),
            },
            ...(invoice.quotation_id
              ? [
                  {
                    key: `qt-${invoice.quotation_id}`,
                    label: previewLabel(t, "quotation", invoice.quotation_number),
                    path: `/api/bff/quotations/${invoice.quotation_id}/pdf`,
                  },
                ]
              : []),
          ]}
        />
        {canEmail("invoice", invoice.status) ? <EmailDocumentButton kind="invoice" docId={invoice.id} /> : null}
        {canSendLine("invoice", invoice.status) ? <LineDocumentButton kind="invoice" docId={invoice.id} /> : null}
        {allowed.void ? <Button variant="danger" onClick={() => setPending("void")}>{t("invoices.void")}</Button> : null}
        {allowed.remove ? <Button variant="danger" onClick={() => setPending("delete")}>{t("invoices.delete")}</Button> : null}
      </div>
      {invoice.refunds?.length ? (
        <p className="text-[12px] text-[var(--muted)]">{t("invoices.voidBlockedByRefund")}</p>
      ) : invoice.status === "ISSUED" && hasIssuedReceipt ? (
        <p className="text-[12px] text-[var(--muted)]">{t("invoices.voidBlockedByReceipt")}</p>
      ) : invoice.status === "ISSUED" && hasIssuedAdjustment ? (
        <p className="text-[12px] text-[var(--muted)]">{t("invoices.voidBlocked")}</p>
      ) : null}
      <ConfirmAction
        open={pending !== null}
        onOpenChange={(open) => (open ? undefined : setPending(null))}
        title={pending ? t(`invoices.${pending}Title`, { ref }) : ""}
        body={pending === "void" && invoice.sales_order_id === null ? t("invoices.voidBodyService") : pending ? t(`invoices.${pending}Body`) : ""}
        button={pending === "issue" ? t("invoices.issue") : pending === "void" ? t("invoices.void") : t("invoices.delete")}
        danger={pending !== "issue"}
        needsReason={pending === "void"}
        reasonLabel={t("invoices.voidReason")}
        busy={action.isPending || del.isPending}
        error={failed ? errorText(mutationError, "") : null}
        onConfirm={confirm}
      />
    </div>
  );
}

/** F4a: revenue without VAT, frozen cost of goods sold and gross profit (Admin only). */
function CostSection({ cost }: { cost: CostSummary }) {
  const t = useT();
  const negative = cost.gross_profit.startsWith("-");
  return (
    <Section title={t("invoices.costTitle")}>
      <Row label={t("invoices.revenueExVat")}><MoneyDisplay value={cost.revenue} /></Row>
      <Row label={t("invoices.cogs")}><MoneyDisplay value={cost.cogs} /></Row>
      <Row label={t("invoices.grossProfit")}>
        <MoneyDisplay value={cost.gross_profit} className={negative ? "font-semibold text-[var(--danger)]" : "font-semibold"} />
      </Row>
      {cost.margin_percent != null ? <Row label={t("invoices.margin")}>{cost.margin_percent}%</Row> : null}
      {!cost.cost_complete ? (
        <p className="py-2 text-[12px] text-[var(--warning)]">{t("invoices.costMissing", { qty: cost.cost_missing_quantity })}</p>
      ) : null}
    </Section>
  );
}

function DetailBody({ id, onAdjust, onOpenAdjustment, onRecordPayment, onOpenReceipt, onDeleted }: {
  id: number;
  onAdjust: (invoice: InvoiceDetail) => void;
  onOpenAdjustment: (id: number) => void;
  onRecordPayment: (invoice: InvoiceDetail) => void;
  onOpenReceipt: (id: number) => void;
  onDeleted: () => void;
}) {
  const { t, locale } = useI18n();
  const query = useInvoice(id);
  const [editing, setEditing] = React.useState(false);
  if (query.isLoading) return <LoadingState label={t("invoices.loading")} />;
  if (query.isError || !query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const inv = query.data;
  const customer = inv.customer_snapshot ?? {};
  const vatOn = vatRegistered(inv.seller_snapshot, inv.vat_amount);
  const terms = inv.credit_days === 0 ? t("invoices.cashTerms") : t("invoices.daysTerms", { n: inv.credit_days });

  return (
    <div className="wc-detail flex flex-col gap-5">
      <DocTrail inPanel stop={{ kind: "INVOICE", id: inv.id, number: linkedNumber(t, { id: inv.id, number: inv.invoice_number }) }} />
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="mono text-[16px] font-semibold">{inv.invoice_number ?? t("invoices.draftRef", { id: inv.id })}</div>
          <div className="text-[13px] text-[var(--muted)]">{String(customer.name ?? inv.customer_name ?? "—")}</div>
        </div>
        <div className="flex flex-col items-end gap-1">
          <FinanceStatusBadge status={inv.status} overdue={inv.is_overdue} />
          <PaymentStatusBadge status={inv.payment_status} />
        </div>
      </div>

      {inv.is_overdue ? <Banner tone="warning" title={t("invoices.overdueNote", { date: formatDocDate(inv.due_date, locale) })} /> : null}
      {inv.status === "VOID" && inv.void_reason ? <Banner tone="info" title={t("invoices.voidedBecause", { reason: inv.void_reason })} /> : null}

      {editing && inv.status === "DRAFT" ? (
        <DraftEditor invoice={inv} onDone={() => setEditing(false)} />
      ) : (
        <>
          <InvoiceActions invoice={inv} onEdit={() => setEditing(true)} onAdjust={onAdjust} onRecordPayment={onRecordPayment} onDeleted={onDeleted} />

          <Section title={t("sales.summary")}>
            <Row label={t("invoices.issueDate")}>{formatDocDate(inv.issue_date, locale)}</Row>
            <Row label={t("invoices.dueDate")}>{inv.due_date ? `${formatDocDate(inv.due_date, locale)} (${terms})` : terms}</Row>
            <Row label={t("invoices.customer")}>{String(customer.name ?? inv.customer_name ?? "—")}</Row>
            <Row label={t("invoices.salesOrder")}>
              {inv.sales_order_id === null ? (
                t("invoices.noSalesOrder")
              ) : (
                <DocLink className="mono underline" stop={{ kind: "SALES_ORDER", id: inv.sales_order_id }}>
                  {inv.sales_order_number ?? `#${inv.sales_order_id}`}
                </DocLink>
              )}
            </Row>
            {inv.quotation_number && inv.quotation_id ? (
              <Row label={t("invoices.quotation")}>
                <DocLink className="mono underline" stop={{ kind: "QUOTATION", id: inv.quotation_id }}>
                  {inv.quotation_number}
                </DocLink>
              </Row>
            ) : null}
            {inv.customer_reference ? (
              <Row label={t("sales.customerReference")}>
                <span className="mono">{inv.customer_reference}</span>
              </Row>
            ) : null}
          </Section>

          <Section title={t("invoices.lines")}>
            {inv.items.map((item) => (
              <div key={item.id} className="border-b border-[var(--border)] py-2 text-[13px] last:border-b-0">
                <div className="font-medium">{item.description}</div>
                <div className="flex items-baseline justify-between gap-3 text-[var(--muted)]">
                  <span>
                    {item.item_type !== "PRODUCT" && t(CHARGE_LABEL[item.item_type]) !== item.description ? <>{t(CHARGE_LABEL[item.item_type])} · </> : null}
                    <LineQuantityPrice item={item} />
                    {item.discount_amount !== "0.00" ? (
                      <> − <MoneyDisplay value={item.discount_amount} /></>
                    ) : null}
                  </span>
                  <MoneyDisplay value={item.line_total} className="font-semibold text-[var(--foreground)]" />
                </div>
                {inv.status === "ISSUED" && item.item_type === "PRODUCT" && item.cost_total ? (
                  <div className="text-right text-[11px] text-[var(--muted)]">
                    {t("invoices.lineCost", { amount: formatMoney(item.cost_total) })}
                    {costIncomplete(item.cost_missing_quantity) ? " *" : ""}
                  </div>
                ) : null}
              </div>
            ))}
          </Section>

          <Section title={t("invoices.totals")}>
            <Row label={t("invoices.subtotal")}><MoneyDisplay value={inv.subtotal} /></Row>
            {inv.discount_total !== "0.00" ? <Row label={t("invoices.discount")}><MoneyDisplay value={inv.discount_total} /></Row> : null}
            {vatOn ? <Row label={t("invoices.vat")}><MoneyDisplay value={inv.vat_amount} /></Row> : null}
            <Row label={t("invoices.grandTotal")}><MoneyDisplay value={inv.grand_total} className="font-semibold" /></Row>
            {inv.adjusted_total !== "0.00" ? <Row label={t("invoices.adjusted")}><MoneyDisplay value={inv.adjusted_total} /></Row> : null}
            {inv.paid_total && inv.paid_total !== "0.00" ? <Row label={t("invoices.paid")}><MoneyDisplay value={inv.paid_total} /></Row> : null}
            {inv.status === "ISSUED" || inv.adjusted_total !== "0.00" ? (
              <Row label={t("invoices.balance")}><MoneyDisplay value={inv.balance} className="font-semibold" /></Row>
            ) : null}
          </Section>
          {!vatOn ? <p className="text-[12px] text-[var(--muted)]">{t("invoices.notTaxInvoice")}</p> : null}

          {inv.status === "ISSUED" && inv.cost_summary ? <CostSection cost={inv.cost_summary} /> : null}

          {inv.status !== "DRAFT" ? (
            <Section title={t("invoices.adjustments")}>
              {inv.adjustments.length === 0 ? (
                <p className="py-2 text-[13px] text-[var(--muted)]">{t("invoices.noAdjustments")}</p>
              ) : (
                inv.adjustments.map((a) => (
                  <Row key={a.id} label={a.adjustment_number ?? t("adjustments.draftRef", { id: a.id })}>
                    <button type="button" className="inline-flex items-center gap-2 underline" onClick={() => onOpenAdjustment(a.id)}>
                      <MoneyDisplay value={a.grand_total} />
                      <FinanceStatusBadge status={a.status} />
                    </button>
                  </Row>
                ))
              )}
            </Section>
          ) : null}

          {inv.status !== "DRAFT" ? (
            <Section title={t("invoices.payments")}>
              {(inv.payments ?? []).length === 0 ? (
                <p className="py-2 text-[13px] text-[var(--muted)]">{t("invoices.noPayments")}</p>
              ) : (
                (inv.payments ?? []).map((p) => (
                  <Row key={`${p.id}`} label={`${formatDocDate(p.received_date, locale)} · ${methodLabel(t, p.method)}`}>
                    <button type="button" className="inline-flex items-center gap-2 underline" onClick={() => onOpenReceipt(p.id)}>
                      <span className="mono">{p.receipt_number}</span>
                      <MoneyDisplay value={p.amount} />
                      {p.status !== "ISSUED" ? <FinanceStatusBadge status={p.status} /> : null}
                    </button>
                  </Row>
                ))
              )}
              {(inv.refunds ?? []).map((r) => (
                <Row key={`refund-${r.id}`} label={`${formatDocDate(businessDayAndTime(r.refunded_at)?.day, locale)} · ${methodLabel(t, r.method)}`}>
                  {t("invoices.refunded", { number: r.adjustment_number })}{" "}
                  <span className="whitespace-nowrap">−<MoneyDisplay value={r.amount} /></span>
                </Row>
              ))}
            </Section>
          ) : null}

          <LedgerSection type="INVOICE" id={inv.id} status={inv.status} />

          {inv.notes ? (
            <Section title={t("invoices.notes")}>
              <p className="whitespace-pre-line py-2 text-[13px]">{inv.notes}</p>
            </Section>
          ) : null}
        </>
      )}
    </div>
  );
}

export function InvoiceDetailDrawer({ id, open, onOpenChange, onAdjust, onOpenAdjustment, onRecordPayment, onOpenReceipt }: {
  id: number | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onAdjust: (invoice: InvoiceDetail) => void;
  onOpenAdjustment: (id: number) => void;
  onRecordPayment: (invoice: InvoiceDetail) => void;
  onOpenReceipt: (id: number) => void;
}) {
  const t = useT();
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent title={t("invoices.detailTitle")}>
        {id !== null ? (
          <DetailBody
            key={id}
            id={id}
            onAdjust={onAdjust}
            onOpenAdjustment={onOpenAdjustment}
            onRecordPayment={onRecordPayment}
            onOpenReceipt={onOpenReceipt}
            onDeleted={() => onOpenChange(false)}
          />
        ) : null}
      </DrawerContent>
    </Drawer>
  );
}
