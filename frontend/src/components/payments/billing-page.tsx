"use client";

import { Ban, Trash2 } from "lucide-react";

import { DocumentsTable } from "@/components/document-page/documents-table";
import { FinanceDocument, FinancePage, useAdminId, useLeave, useSteps, usualSteps } from "@/components/document-page/finance-page";
import { StepButtons, type MenuEntry, type StepAction } from "@/components/document-page/frame";
import { linkedNumber } from "@/components/document-page/kinds";
import { Notes, Sections, type Fact } from "@/components/document-page/parts";
import type { Step } from "@/components/document-page/status-line";
import { previewLabel, previewVersion, relatedInvoices } from "@/components/documents/doc-preview";
import { FinanceStatusBadge } from "@/components/invoices/doc-parts";
import { useFinanceDrawers } from "@/components/invoices/finance-drawers";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Banner } from "@/components/ui/states";
import { billingActions, type BillingDetail } from "@/lib/api/schemas/payments";
import { formatDocDate, formatMoney } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useBillingAction, useBillingNote, useDeleteBillingDraft } from "@/lib/query/payments";
import { nextBillingStep, type BillingStep } from "./next-step";

const STEPS: readonly Step[] = [
  { key: "draft", statuses: ["DRAFT"], label: "status.DRAFT" },
  { key: "issued", statuses: ["ISSUED"], label: "status.ISSUED" },
  { key: "collected", statuses: ["PAID"], label: "docPage.stepCollected" },
];
const WORDS = usualSteps("billing");

/** `/billing-notes/{id}`: a billing note on one page. */
export function BillingPage({ id }: { id: number }) {
  return (
    <FinanceDocument kind="BILLING_NOTE" id={id} query={useBillingNote(useAdminId(id))}>
      {(note) => <Loaded note={note} />}
    </FinanceDocument>
  );
}

function Loaded({ note }: { note: BillingDetail }) {
  const { t, locale } = useI18n();
  const number = linkedNumber(t, { id: note.id, number: note.billing_number });
  const stop = { kind: "BILLING_NOTE", id: note.id, number } as const;
  const finance = useFinanceDrawers(stop);
  const leave = useLeave(stop);
  const action = useBillingAction();
  const remove = useDeleteBillingDraft();

  const { ask, question } = useSteps({
    words: WORDS,
    failed: "billing.actionFailed",
    reference: number,
    run: async (step, reason) => {
      if (step === "delete") {
        await remove.mutateAsync(note.id);
        return leave();
      }
      const done = await action.mutateAsync({ id: note.id, action: step, reason: step === "void" ? reason : undefined });
      return { number: done.billing_number ?? "" };
    },
  });

  const allowed = billingActions(note.status);
  const next = nextBillingStep(note);
  const actions: Record<BillingStep, StepAction> = {
    issue: { label: t("billing.issue"), run: () => ask("issue") },
    edit: { label: t("billing.edit"), run: () => finance.openBillingForm(note) },
    pay: {
      label: t("docPage.receivePayment"),
      run: () => finance.openPayment({ customerId: note.customer_id, customerName: note.customer_name ?? null, invoiceIds: next.open }),
    },
  };
  const danger: MenuEntry[] = [
    ...(allowed.void ? [{ label: t("billing.void"), icon: Ban, onSelect: () => ask("void"), danger: true }] : []),
    ...(allowed.remove ? [{ label: t("billing.delete"), icon: Trash2, onSelect: () => ask("delete"), danger: true }] : []),
  ];

  const facts: Fact[] = [
    { label: t("invoices.issueDate"), value: note.issue_date ? formatDocDate(note.issue_date, locale) : null },
    { label: t("billing.paymentDueDate"), value: note.payment_due_date ? formatDocDate(note.payment_due_date, locale) : null },
  ];
  return (
    <>
      <FinancePage
        stop={stop}
        status={note.status}
        badge={<FinanceStatusBadge status={note.status} />}
        party={note.customer_name ?? "—"}
        total={{ label: t("billing.total"), value: <MoneyDisplay value={note.total_amount} /> }}
        docs={[
          {
            key: `bn-${note.id}`,
            label: previewLabel(t, "billing", note.billing_number),
            path: `/api/bff/billing-notes/${note.id}/pdf`,
            version: previewVersion(note.status, note.updated_at),
          },
          ...relatedInvoices(t, note.items),
        ]}
        banner={note.status === "VOID" && note.void_reason ? <Banner tone="info" title={t("billing.voidedBecause", { reason: note.void_reason })} /> : null}
        steps={STEPS}
        at={next.collected ? "PAID" : note.status}
        next={t(next.text, { amount: formatMoney(next.owed), due: formatDocDate(note.payment_due_date, locale) })}
        buttons={<StepButtons next={next} actions={actions} />}
        danger={danger}
        facts={facts}
      >
        <DocumentsTable
          title={t("billing.invoices")}
          columns={[t("docPage.colBilled"), t("billing.balanceNow")]}
          rows={note.items.map((item) => ({
            id: item.id,
            documentId: item.invoice_id,
            number: item.invoice_number,
            under: t("payments.dueOn", { date: formatDocDate(item.due_date, locale) }),
            cells: [
              <MoneyDisplay key="billed" value={item.amount} />,
              item.current_balance != null ? <MoneyDisplay key="now" value={item.current_balance} /> : "—",
            ],
          }))}
          foot={[{ label: t("billing.total"), value: <MoneyDisplay value={note.total_amount} /> }]}
          note={t("billing.infoOnly")}
        />
        <Sections>
          <Notes title={t("payments.notes")} text={note.notes} />
        </Sections>
      </FinancePage>
      {finance.drawers}
      {question}
    </>
  );
}
