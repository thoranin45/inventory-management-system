"use client";

import { Ban, Trash2 } from "lucide-react";

import { FinanceDocument, FinancePage, useAdminId, useLeave, useSteps, usualSteps } from "@/components/document-page/finance-page";
import { StepButtons, type MenuEntry, type StepAction } from "@/components/document-page/frame";
import { GoodsTable } from "@/components/document-page/goods-table";
import { linkedNumber } from "@/components/document-page/kinds";
import { Cards, Row, Section } from "@/components/document-page/parts";
import type { Step } from "@/components/document-page/status-line";
import { previewLabel, previewVersion, relatedInvoices } from "@/components/documents/doc-preview";
import { LedgerSection } from "@/components/gl/ledger-section";
import { UnitQuantity } from "@/components/orders/unit-quantity";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Banner } from "@/components/ui/states";
import { adjustmentActions, type AdjustmentDetail } from "@/lib/api/schemas/invoices";
import { isZero } from "@/lib/decimal";
import { formatDocDate, formatMoney, shortReceiptRef } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useAdjustment, useAdjustmentAction, useDeleteAdjustmentDraft } from "@/lib/query/invoices";
import { FinanceStatusBadge, vatRegistered } from "./doc-parts";
import { useFinanceDrawers } from "./finance-drawers";
import { nextNoteStep, type DraftStep } from "./next-step";

const STEPS: readonly Step[] = [
  { key: "draft", statuses: ["DRAFT"], label: "status.DRAFT" },
  { key: "issued", statuses: ["ISSUED"], label: "status.ISSUED" },
];
const WORDS = usualSteps("adjustments");

/** `/adjustment-notes/{id}`: a note that takes something off an invoice, on one page. */
export function AdjustmentPage({ id }: { id: number }) {
  return (
    <FinanceDocument kind="ADJUSTMENT_NOTE" id={id} query={useAdjustment(useAdminId(id))}>
      {(note) => <Loaded note={note} />}
    </FinanceDocument>
  );
}

function Loaded({ note }: { note: AdjustmentDetail }) {
  const { t, locale } = useI18n();
  const number = linkedNumber(t, { id: note.id, number: note.adjustment_number });
  const stop = { kind: "ADJUSTMENT_NOTE", id: note.id, number } as const;
  const finance = useFinanceDrawers(stop);
  const leave = useLeave(stop);
  const action = useAdjustmentAction();
  const remove = useDeleteAdjustmentDraft();

  const { ask, question } = useSteps({
    words: WORDS,
    failed: "adjustments.actionFailed",
    reference: number,
    run: async (step, reason) => {
      if (step === "delete") {
        await remove.mutateAsync(note.id);
        return leave();
      }
      const done = await action.mutateAsync({ id: note.id, action: step, reason: step === "void" ? reason : undefined });
      return { number: done.adjustment_number ?? "" };
    },
  });

  const allowed = adjustmentActions(note.status);
  const next = nextNoteStep(note);
  const actions: Record<DraftStep, StepAction> = {
    issue: { label: t("adjustments.issue"), run: () => ask("issue") },
    edit: { label: t("adjustments.edit"), run: () => finance.openAdjustmentForm(note.invoice_id, note) },
  };
  const danger: MenuEntry[] = [
    ...(allowed.void
      ? [
          {
            label: t("adjustments.void"),
            icon: Ban,
            onSelect: () => ask("void"),
            danger: true,
            blocked: note.refunded ? t("invoices.voidBlockedByRefund") : undefined,
          },
        ]
      : []),
    ...(allowed.remove ? [{ label: t("adjustments.delete"), icon: Trash2, onSelect: () => ask("delete"), danger: true }] : []),
  ];

  const vatOn = vatRegistered(note.seller_snapshot, note.vat_amount);
  return (
    <>
      <FinancePage
        stop={stop}
        status={note.status}
        badge={<FinanceStatusBadge status={note.status} />}
        party={note.customer_name ?? "—"}
        total={{ label: t("adjustments.total"), value: <MoneyDisplay value={note.grand_total} /> }}
        docs={[
          {
            key: `cn-${note.id}`,
            label: previewLabel(t, "adjustment", note.adjustment_number),
            path: `/api/bff/adjustment-notes/${note.id}/pdf`,
            version: previewVersion(note.status, note.updated_at),
          },
          ...relatedInvoices(t, [{ invoice_id: note.invoice_id, invoice_number: note.invoice_number }]),
        ]}
        banner={note.status === "VOID" && note.void_reason ? <Banner tone="info" title={t("adjustments.voidedBecause", { reason: note.void_reason })} /> : null}
        steps={STEPS}
        next={t(next.text, { number: note.invoice_number ?? `#${note.invoice_id}` })}
        buttons={<StepButtons next={next} actions={actions} />}
        danger={danger}
      >
        <GoodsTable
          title={t("adjustments.lines")}
          quantity={t("docPage.colQuantity")}
          rows={note.items.map((item) => ({
            id: item.id,
            name: item.description,
            under: item.discount_amount && !isZero(item.discount_amount) ? `${t("invoices.discount")} ${formatMoney(item.discount_amount)}` : undefined,
            ordered: <UnitQuantity value={item.quantity} unit={item} />,
            price: <MoneyDisplay value={item.unit_price} />,
            total: <MoneyDisplay value={item.line_total} />,
          }))}
          foot={[
            ...(vatOn
              ? [
                  { label: t("invoices.subtotal"), value: <MoneyDisplay value={note.subtotal} /> },
                  { label: t("invoices.vat"), value: <MoneyDisplay value={note.vat_amount} /> },
                ]
              : []),
            { label: t("adjustments.total"), value: <MoneyDisplay value={note.grand_total} /> },
          ]}
          note={t("adjustments.internalNote")}
        />
        <Cards>
          <Section title={t("docPage.details")}>
            <Row label={t("invoices.issueDate")}>{formatDocDate(note.issue_date, locale)}</Row>
            {note.sales_return_receipt_number ? (
              <Row label={t("adjustments.returnReceipt")}>
                <span className="mono" title={note.sales_return_receipt_number}>
                  {shortReceiptRef(note.sales_return_receipt_number)}
                </span>
              </Row>
            ) : null}
            <Row label={t("adjustments.reason")}>{note.reason}</Row>
          </Section>
          <LedgerSection type="ADJUSTMENT_NOTE" id={note.id} status={note.status} card />
        </Cards>
      </FinancePage>
      {finance.drawers}
      {question}
    </>
  );
}
