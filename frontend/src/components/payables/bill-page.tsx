"use client";

import { Ban, Trash2 } from "lucide-react";

import { DocLink } from "@/components/document-page/doc-trail";
import { FinanceDocument, FinancePage, useAdminId, useLeave, useSteps, usualSteps } from "@/components/document-page/finance-page";
import { StepButtons, type MenuEntry, type StepAction } from "@/components/document-page/frame";
import { GoodsTable, type FootLine } from "@/components/document-page/goods-table";
import { linkedNumber } from "@/components/document-page/kinds";
import { Folded, Notes, Row, Section, Sections, type Fact } from "@/components/document-page/parts";
import type { Step } from "@/components/document-page/status-line";
import { AttachmentsSection } from "@/components/documents/attachments";
import { LedgerSection } from "@/components/gl/ledger-section";
import { accountName } from "@/components/gl/parts";
import { FinanceStatusBadge } from "@/components/invoices/doc-parts";
import { UnitQuantity } from "@/components/orders/unit-quantity";
import { methodLabel, PaymentStatusBadge } from "@/components/payments/payment-parts";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Banner } from "@/components/ui/states";
import type { BillDetail } from "@/lib/api/schemas/payables";
import { isZero } from "@/lib/decimal";
import { formatDocDate, formatMoney } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useBill, useBillAction, useDeleteBillDraft } from "@/lib/query/payables";
import { allowedForBill, billVoidBlock, isUnpaid, nextBillStep, type BillStep } from "./next-step";
import { usePayablesDrawers } from "./payables-drawers";

const STEPS: readonly Step[] = [
  { key: "draft", statuses: ["DRAFT"], label: "status.DRAFT" },
  { key: "issued", statuses: ["ISSUED"], label: "status.ISSUED" },
  { key: "paid", statuses: ["PAID"], label: "docPage.stepPaid" },
];
const WORDS = usualSteps("payables");

/** `/supplier-bills/{id}`: a supplier's bill on one page. */
export function BillPage({ id }: { id: number }) {
  return (
    <FinanceDocument kind="SUPPLIER_BILL" id={id} query={useBill(useAdminId(id))}>
      {(bill) => <Loaded bill={bill} />}
    </FinanceDocument>
  );
}

function Loaded({ bill }: { bill: BillDetail }) {
  const { t, locale } = useI18n();
  const number = linkedNumber(t, { id: bill.id, number: bill.bill_number });
  const stop = { kind: "SUPPLIER_BILL", id: bill.id, number } as const;
  const payables = usePayablesDrawers(stop);
  const leave = useLeave(stop);
  const action = useBillAction();
  const remove = useDeleteBillDraft();

  const { ask, question } = useSteps({
    words: WORDS,
    failed: "payables.actionFailed",
    reference: number,
    run: async (step, reason) => {
      if (step === "delete") {
        await remove.mutateAsync(bill.id);
        return leave();
      }
      const done = await action.mutateAsync({ id: bill.id, action: step, reason: step === "void" ? reason : undefined });
      return { number: done.bill_number ?? "" };
    },
  });

  const allowed = allowedForBill(bill);
  const next = nextBillStep(bill);
  const actions: Record<BillStep, StepAction> = {
    issue: { label: t("payables.issue"), run: () => ask("issue") },
    edit: { label: t("payables.edit"), run: () => payables.openBillForm(bill) },
    pay: {
      label: t("docPage.payBill"),
      run: () => payables.openPay({ supplierId: bill.supplier_id, supplierName: bill.supplier_name ?? null, billId: bill.id }),
    },
  };
  const block = billVoidBlock(bill);
  const danger: MenuEntry[] = [
    ...(allowed.void || block ? [{ label: t("payables.void"), icon: Ban, onSelect: () => ask("void"), danger: true, blocked: block ? t(block) : undefined }] : []),
    ...(allowed.remove ? [{ label: t("payables.delete"), icon: Trash2, onSelect: () => ask("delete"), danger: true }] : []),
  ];

  const terms = bill.credit_days === 0 ? t("invoices.cashTerms") : t("invoices.daysTerms", { n: bill.credit_days });
  const facts: Fact[] = [
    { label: t("payables.supplierInvoiceNo"), value: bill.supplier_invoice_no ? <span className="mono">{bill.supplier_invoice_no}</span> : null },
    { label: t("payables.supplierInvoiceDate"), value: bill.supplier_invoice_date ? formatDocDate(bill.supplier_invoice_date, locale) : null },
    { label: t("payables.billDate"), value: bill.bill_date ? formatDocDate(bill.bill_date, locale) : null },
    { label: t("payables.dueDate"), value: bill.due_date ? `${formatDocDate(bill.due_date, locale)} (${terms})` : terms },
  ];
  return (
    <>
      <FinancePage
        stop={stop}
        status={bill.status}
        badge={
          // once it is issued, what matters is whether it is paid
          bill.status === "ISSUED" && bill.payment_status && !bill.is_overdue ? (
            <PaymentStatusBadge status={bill.payment_status} />
          ) : (
            <FinanceStatusBadge status={bill.status} overdue={bill.is_overdue} />
          )
        }
        party={bill.supplier_name ?? "—"}
        total={{ label: t(isZero(bill.vat_amount) ? "payables.grandTotal" : "docPage.totalWithVat"), value: <MoneyDisplay value={bill.grand_total} /> }}
        banner={bill.status === "VOID" && bill.void_reason ? <Banner tone="info" title={t("payments.voidedBecause", { reason: bill.void_reason })} /> : null}
        steps={STEPS}
        at={bill.status === "ISSUED" && !isUnpaid(bill) ? "PAID" : bill.status}
        next={t(next.text, { amount: formatMoney(bill.balance), due: formatDocDate(bill.due_date, locale) })}
        buttons={<StepButtons next={next} actions={actions} />}
        danger={danger}
        facts={facts}
      >
        <Lines bill={bill} />
        <Sections>
          <Payments bill={bill} />
          <Notes title={t("payments.notes")} text={bill.notes} />
          <AttachmentsSection type="SUPPLIER_BILL" id={bill.id} status={bill.status} card />
        </Sections>
        <Folded>
          <LedgerSection type="SUPPLIER_BILL" id={bill.id} status={bill.status} card />
        </Folded>
      </FinancePage>
      {payables.drawers}
      {question}
    </>
  );
}

function Lines({ bill }: { bill: BillDetail }) {
  const { t, locale } = useI18n();
  const money = (label: string, value: string, strong = false): FootLine => ({ label, value: <MoneyDisplay value={value} />, strong });
  const discounted = !isZero(bill.discount_amount);
  const taxed = !isZero(bill.vat_amount);
  const paid = !isZero(bill.paid_total);
  return (
    <GoodsTable
      title={t("payables.lines")}
      quantity={t("docPage.colQuantity")}
      rows={bill.items.map((item) => ({
        id: item.id,
        name: item.description,
        under: item.expense_account ? accountName(item.expense_account, locale) : null,
        ordered: <UnitQuantity value={item.quantity} unit={item} plain />,
        price: <MoneyDisplay value={item.unit_price} />,
        total: <MoneyDisplay value={item.line_total} />,
      }))}
      foot={[
        ...(discounted || taxed ? [money(t("payables.subtotal"), bill.subtotal)] : []),
        ...(discounted ? [money(t("payables.discount"), bill.discount_amount)] : []),
        ...(taxed ? [money(t("payables.vat"), bill.vat_amount)] : []),
        money(t("payables.grandTotal"), bill.grand_total, true),
        ...(paid ? [money(t("payables.paid"), bill.paid_total), money(t("payments.balanceLabel"), bill.balance)] : []),
      ]}
    />
  );
}

/** What was paid, when and how; a voided voucher stays in the list. */
function Payments({ bill }: { bill: BillDetail }) {
  const { t, locale } = useI18n();
  if (bill.payments.length === 0) return null;
  return (
    <Section title={t("payables.payments")}>
      {bill.payments.map((p) => (
        <Row key={p.id} label={`${formatDocDate(p.paid_date, locale)} · ${methodLabel(t, p.method)}`}>
          <span className="inline-flex flex-wrap items-center justify-end gap-x-2">
            <DocLink stop={{ kind: "PAYMENT_VOUCHER", id: p.id }} className="mono underline">
              {p.voucher_number}
            </DocLink>
            <MoneyDisplay value={p.amount} />
            {p.status !== "ISSUED" ? <FinanceStatusBadge status={p.status} /> : null}
          </span>
          {isZero(p.wht_amount) ? null : (
            <span className="block text-[12px] text-[var(--muted)]">
              {t("payments.wht")} <MoneyDisplay value={p.wht_amount} />
            </span>
          )}
        </Row>
      ))}
    </Section>
  );
}
