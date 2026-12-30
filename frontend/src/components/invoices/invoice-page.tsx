"use client";

import * as React from "react";
import { Ban, FileMinus, Trash2 } from "lucide-react";

import { DocLink } from "@/components/document-page/doc-trail";
import { FinanceDocument, FinancePage, useAdminId, useLeave, useSteps, usualSteps, type StepWords } from "@/components/document-page/finance-page";
import { StepButtons, type MenuEntry, type StepAction } from "@/components/document-page/frame";
import { GoodsTable, type FootLine } from "@/components/document-page/goods-table";
import { linkedNumber } from "@/components/document-page/kinds";
import { Folded, Notes, Row, Section, Sections, type Fact } from "@/components/document-page/parts";
import type { Step } from "@/components/document-page/status-line";
import { previewLabel, previewVersion } from "@/components/documents/doc-preview";
import { LedgerSection } from "@/components/gl/ledger-section";
import { UnitQuantity } from "@/components/orders/unit-quantity";
import { methodLabel, PaymentStatusBadge } from "@/components/payments/payment-parts";
import { FoldSection } from "@/components/ui/fold";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Banner } from "@/components/ui/states";
import { costIncomplete, type CostSummary } from "@/lib/api/schemas/costing";
import type { InvoiceDetail, InvoiceItem } from "@/lib/api/schemas/invoices";
import { isZero } from "@/lib/decimal";
import { businessDayAndTime, formatDocDate, formatMoney } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { useDeleteInvoiceDraft, useInvoice, useInvoiceAction } from "@/lib/query/invoices";
import { cn } from "@/lib/utils";
import { CHARGE_LABEL } from "./charge-lines";
import { FinanceStatusBadge, vatRegistered } from "./doc-parts";
import { useFinanceDrawers } from "./finance-drawers";
import { InvoiceDraftEditor } from "./invoice-draft-editor";
import { allowedForInvoice, invoiceVoidBlock, isOwed, nextInvoiceStep, type InvoiceStep } from "./next-step";

const STEPS: readonly Step[] = [
  { key: "draft", statuses: ["DRAFT"], label: "status.DRAFT" },
  { key: "issued", statuses: ["ISSUED"], label: "status.ISSUED" },
  { key: "paid", statuses: ["PAID"], label: "docPage.stepPaid" },
];
const WORDS = usualSteps("invoices");
/** Without an order there is nothing to invoice again. */
const SERVICE_WORDS: Record<keyof typeof WORDS, StepWords> = { ...WORDS, void: { ...WORDS.void, body: "invoices.voidBodyService" } };

/** `/invoices/{id}`: an invoice on one page. */
export function InvoicePage({ id }: { id: number }) {
  return (
    <FinanceDocument kind="INVOICE" id={id} query={useInvoice(useAdminId(id))}>
      {(invoice) => <Loaded invoice={invoice} />}
    </FinanceDocument>
  );
}

function Loaded({ invoice }: { invoice: InvoiceDetail }) {
  const { t, locale } = useI18n();
  const number = linkedNumber(t, { id: invoice.id, number: invoice.invoice_number });
  const stop = { kind: "INVOICE", id: invoice.id, number } as const;
  const finance = useFinanceDrawers(stop);
  const leave = useLeave(stop);
  const action = useInvoiceAction();
  const remove = useDeleteInvoiceDraft();
  /** null: not since the page was opened, so nothing fades in with it */
  const [writing, setWriting] = React.useState<boolean | null>(null);
  const editing = writing === true && invoice.status === "DRAFT";

  const { ask, question } = useSteps({
    words: invoice.sales_order_id === null ? SERVICE_WORDS : WORDS,
    failed: "invoices.actionFailed",
    reference: number,
    run: async (step, reason) => {
      if (step === "delete") {
        await remove.mutateAsync(invoice.id);
        return leave();
      }
      const done = await action.mutateAsync({ id: invoice.id, action: step, reason: step === "void" ? reason : undefined });
      return { number: done.invoice_number ?? "" };
    },
  });

  const allowed = allowedForInvoice(invoice);
  const next = nextInvoiceStep(invoice);
  const actions: Record<InvoiceStep, StepAction> = {
    issue: { label: t("invoices.issue"), run: () => ask("issue") },
    edit: { label: t("invoices.edit"), run: () => setWriting(true) },
    pay: {
      label: t("docPage.receivePayment"),
      run: () => finance.openPayment({ customerId: invoice.customer_id, customerName: invoice.customer_name ?? null, invoiceIds: [invoice.id] }),
    },
  };
  const block = invoiceVoidBlock(invoice);
  const menu: MenuEntry[] = allowed.adjust ? [{ label: t("invoices.newAdjustment"), icon: FileMinus, onSelect: () => finance.openAdjustmentForm(invoice.id, null) }] : [];
  const danger: MenuEntry[] = [
    ...(allowed.void || block
      ? [{ label: t("invoices.void"), icon: Ban, onSelect: () => ask("void"), danger: true, blocked: block ? t(block) : undefined }]
      : []),
    ...(allowed.remove ? [{ label: t("invoices.delete"), icon: Trash2, onSelect: () => ask("delete"), danger: true }] : []),
  ];

  const terms = invoice.credit_days === 0 ? t("invoices.cashTerms") : t("invoices.daysTerms", { n: invoice.credit_days });
  const facts: Fact[] = [
    { label: t("invoices.issueDate"), value: invoice.issue_date ? formatDocDate(invoice.issue_date, locale) : null },
    { label: t("invoices.dueDate"), value: invoice.due_date ? `${formatDocDate(invoice.due_date, locale)} (${terms})` : terms },
    { label: t("sales.customerReference"), value: invoice.customer_reference ? <span className="mono">{invoice.customer_reference}</span> : null },
    // the order itself is among the linked documents
    { label: t("invoices.salesOrder"), value: invoice.sales_order_id === null ? t("invoices.noSalesOrder") : null },
  ];
  const customer = invoice.customer_snapshot ?? {};
  const vatOn = vatRegistered(invoice.seller_snapshot, invoice.vat_amount);
  return (
    <>
      <FinancePage
        stop={stop}
        status={invoice.status}
        badge={
          // once it is issued, what matters is whether it is paid
          invoice.status === "ISSUED" && invoice.payment_status && !invoice.is_overdue ? (
            <PaymentStatusBadge status={invoice.payment_status} />
          ) : (
            <FinanceStatusBadge status={invoice.status} overdue={invoice.is_overdue} />
          )
        }
        party={String(customer.name ?? invoice.customer_name ?? "—")}
        total={{ label: t(vatOn ? "docPage.totalWithVat" : "invoices.grandTotal"), value: <MoneyDisplay value={invoice.grand_total} /> }}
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
        banner={
          invoice.status === "VOID" && invoice.void_reason ? <Banner tone="info" title={t("invoices.voidedBecause", { reason: invoice.void_reason })} /> : null
        }
        steps={STEPS}
        at={invoice.status === "ISSUED" && !isOwed(invoice) ? "PAID" : invoice.status}
        next={editing ? t("docPage.editingDraft") : t(next.text, { amount: formatMoney(invoice.balance), due: formatDocDate(invoice.due_date, locale) })}
        buttons={editing ? null : <StepButtons next={next} actions={actions} />}
        menu={menu}
        danger={editing ? [] : danger}
        facts={editing ? [] : facts}
      >
        {editing ? (
          <div className="wc-view-in p-6">
            <InvoiceDraftEditor invoice={invoice} onDone={() => setWriting(false)} />
          </div>
        ) : (
          <div className={cn("[&>*+*]:border-t [&>*+*]:border-[var(--border)]", writing === false && "wc-view-in")}>
            <Lines invoice={invoice} vatOn={vatOn} />
            <Sections>
              <Payments invoice={invoice} />
              <Notes title={t("invoices.notes")} text={invoice.notes} />
            </Sections>
            <Folded>
              {invoice.status === "ISSUED" && invoice.cost_summary ? <Cost cost={invoice.cost_summary} items={invoice.items} /> : null}
              <LedgerSection type="INVOICE" id={invoice.id} status={invoice.status} card />
            </Folded>
          </div>
        )}
      </FinancePage>
      {finance.drawers}
      {question}
    </>
  );
}

function Lines({ invoice, vatOn }: { invoice: InvoiceDetail; vatOn: boolean }) {
  const t = useT();
  const under = (item: InvoiceItem) => {
    const charge = item.item_type === "PRODUCT" ? null : t(CHARGE_LABEL[item.item_type]);
    return [
      charge !== item.description ? charge : null,
      isZero(item.discount_amount) ? null : `${t("invoices.discount")} ${formatMoney(item.discount_amount)}`,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const money = (label: string, value: string, strong = false): FootLine => ({ label, value: <MoneyDisplay value={value} />, strong });
  const discounted = !isZero(invoice.discount_total);
  const changed = !isZero(invoice.adjusted_total);
  const paid = invoice.paid_total !== undefined && !isZero(invoice.paid_total);
  return (
    <GoodsTable
      title={t("invoices.lines")}
      quantity={t("docPage.colQuantity")}
      rows={invoice.items.map((item) => ({
        id: item.id,
        name: item.description,
        under: under(item),
        ordered: <UnitQuantity value={item.quantity} unit={item} plain />,
        price: <MoneyDisplay value={item.unit_price} />,
        total: <MoneyDisplay value={item.line_total} />,
      }))}
      foot={[
        ...(vatOn || discounted ? [money(t("invoices.subtotal"), invoice.subtotal)] : []),
        ...(discounted ? [money(t("invoices.discount"), invoice.discount_total)] : []),
        ...(vatOn ? [money(t("invoices.vat"), invoice.vat_amount)] : []),
        money(t("invoices.grandTotal"), invoice.grand_total, true),
        ...(changed ? [money(t("invoices.adjusted"), invoice.adjusted_total)] : []),
        ...(paid ? [money(t("invoices.paid"), invoice.paid_total!)] : []),
        ...(changed || paid ? [money(t("invoices.balance"), invoice.balance)] : []),
      ]}
      note={vatOn ? undefined : t("invoices.notTaxInvoice")}
    />
  );
}

/** What was paid and how, and what was given back at the counter. */
function Payments({ invoice }: { invoice: InvoiceDetail }) {
  const { t, locale } = useI18n();
  const { payments = [], refunds = [] } = invoice;
  if (payments.length + refunds.length === 0) return null;
  return (
    <Section title={t("invoices.payments")}>
      {payments.map((p) => (
        <Row key={p.id} label={`${formatDocDate(p.received_date, locale)} · ${methodLabel(t, p.method)}`}>
          <span className="inline-flex flex-wrap items-center justify-end gap-x-2">
            <DocLink stop={{ kind: "PAYMENT_RECEIPT", id: p.id }} className="mono underline">
              {p.receipt_number}
            </DocLink>
            <MoneyDisplay value={p.amount} />
            {p.status !== "ISSUED" ? <FinanceStatusBadge status={p.status} /> : null}
          </span>
        </Row>
      ))}
      {refunds.map((r) => (
        <Row key={`refund-${r.id}`} label={`${formatDocDate(businessDayAndTime(r.refunded_at)?.day, locale)} · ${methodLabel(t, r.method)}`}>
          {t("invoices.refunded", { number: r.adjustment_number })}{" "}
          <span className="whitespace-nowrap">
            −<MoneyDisplay value={r.amount} />
          </span>
        </Row>
      ))}
    </Section>
  );
}

/** F4a: revenue without VAT, frozen cost of goods sold and gross profit; the cost of each line under them. */
function Cost({ cost, items }: { cost: CostSummary; items: readonly InvoiceItem[] }) {
  const t = useT();
  const negative = cost.gross_profit.startsWith("-");
  const costed = items.filter((item) => item.item_type === "PRODUCT" && item.cost_total);
  return (
    <FoldSection
      label={t("invoices.costTitle")}
      value={`${t("invoices.grossProfit")} ${formatMoney(cost.gross_profit)}${cost.margin_percent != null ? ` (${cost.margin_percent}%)` : ""}`}
    >
      <div className="grid gap-x-12 gap-y-3 @min-[720px]:grid-cols-2">
        <div>
          <Row label={t("invoices.revenueExVat")}>
            <MoneyDisplay value={cost.revenue} />
          </Row>
          <Row label={t("invoices.cogs")}>
            <MoneyDisplay value={cost.cogs} />
          </Row>
          <Row label={t("invoices.grossProfit")}>
            <MoneyDisplay value={cost.gross_profit} className={negative ? "font-semibold text-[var(--danger)]" : "font-semibold"} />
          </Row>
          {cost.margin_percent != null ? <Row label={t("invoices.margin")}>{cost.margin_percent}%</Row> : null}
          {!cost.cost_complete ? <p className="py-2 text-[12px] text-[var(--warning)]">{t("invoices.costMissing", { qty: cost.cost_missing_quantity })}</p> : null}
        </div>
        {costed.length > 0 ? (
          <div role="group" aria-label={t("docPage.costPerLine")}>
            {costed.map((item) => (
              <Row key={item.id} label={item.description}>
                {t("invoices.lineCost", { amount: formatMoney(item.cost_total) })}
                {costIncomplete(item.cost_missing_quantity) ? " *" : ""}
              </Row>
            ))}
          </div>
        ) : null}
      </div>
    </FoldSection>
  );
}
