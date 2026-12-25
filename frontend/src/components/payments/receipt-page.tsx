"use client";

import { Ban } from "lucide-react";

import { FinanceDocument, FinancePage, useAdminId, useSteps, type StepWords } from "@/components/document-page/finance-page";
import type { MenuEntry } from "@/components/document-page/frame";
import { InvoicesTable } from "@/components/document-page/invoices-table";
import { Cards, Notes, Row, Section } from "@/components/document-page/parts";
import { AttachmentsSection } from "@/components/documents/attachments";
import { previewLabel, previewVersion, relatedInvoices } from "@/components/documents/doc-preview";
import { PrintPdfButton } from "@/components/documents/print-pdf-button";
import { LedgerSection } from "@/components/gl/ledger-section";
import { FinanceStatusBadge } from "@/components/invoices/doc-parts";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Banner } from "@/components/ui/states";
import { receiptActions, type ReceiptDetail } from "@/lib/api/schemas/payments";
import { isZero } from "@/lib/decimal";
import { formatDocDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useReceipt, useVoidReceipt } from "@/lib/query/payments";
import { methodLabel } from "./payment-parts";

const slipPath = (id: number) => `/api/bff/payment-receipts/${id}/pdf?paper=80mm`;
const WORDS: Record<"void", StepWords> = {
  void: {
    title: "payments.voidTitle",
    body: "payments.voidBody",
    button: "payments.void",
    done: "payments.voidedToast",
    danger: true,
    reason: "payments.voidReason",
  },
};

/** `/payment-receipts/{id}`: a receipt on one page. It is issued as it is recorded, so it has no steps. */
export function ReceiptPage({ id }: { id: number }) {
  return (
    <FinanceDocument kind="PAYMENT_RECEIPT" id={id} query={useReceipt(useAdminId(id))}>
      {(receipt) => <Loaded receipt={receipt} />}
    </FinanceDocument>
  );
}

function Loaded({ receipt }: { receipt: ReceiptDetail }) {
  const { t, locale } = useI18n();
  const voidReceipt = useVoidReceipt();
  const { ask, question } = useSteps({
    words: WORDS,
    failed: "payments.actionFailed",
    reference: receipt.receipt_number,
    run: async (_, reason) => ({ number: (await voidReceipt.mutateAsync({ id: receipt.id, reason })).receipt_number }),
  });
  const danger: MenuEntry[] = receiptActions(receipt.status).void
    ? [
        {
          label: t("payments.void"),
          icon: Ban,
          onSelect: () => ask("void"),
          danger: true,
          blocked: receipt.refunded ? t("invoices.voidBlockedByRefund") : undefined,
        },
      ]
    : [];

  const withheld = !isZero(receipt.wht_total);
  const version = previewVersion(receipt.status);
  return (
    <>
      <FinancePage
        stop={{ kind: "PAYMENT_RECEIPT", id: receipt.id, number: receipt.receipt_number }}
        status={receipt.status}
        badge={<FinanceStatusBadge status={receipt.status} />}
        party={receipt.customer_name ?? "—"}
        total={{ label: t("payments.cashReceived"), value: <MoneyDisplay value={receipt.amount_total} /> }}
        docs={[
          {
            key: `rc-${receipt.id}`,
            label: previewLabel(t, "receipt", receipt.receipt_number),
            path: `/api/bff/payment-receipts/${receipt.id}/pdf`,
            version,
          },
          { key: `rc-${receipt.id}-slip`, label: previewLabel(t, "receiptSlip", receipt.receipt_number), path: slipPath(receipt.id), version },
          ...relatedInvoices(t, receipt.allocations),
        ]}
        banner={
          receipt.status === "VOID" && receipt.void_reason ? <Banner tone="info" title={t("payments.voidedBecause", { reason: receipt.void_reason })} /> : null
        }
        next={t(receipt.status === "VOID" ? "docPage.voidDone" : receipt.refunded ? "docPage.noteRefunded" : "docPage.receiptDone")}
        // for a counter with a thermal printer; the preview shows the same slip as a tab
        buttons={<PrintPdfButton path={slipPath(receipt.id)} label={t("payments.printSlip")} failed={t("payments.slipFailed")} className="h-10" />}
        danger={danger}
      >
        <InvoicesTable
          title={t("payments.invoicesPaid")}
          columns={withheld ? [t("payments.wht"), t("payments.amount")] : [t("payments.amount")]}
          rows={receipt.allocations.map((a) => ({
            id: a.id,
            invoiceId: a.invoice_id,
            number: a.invoice_number,
            under: formatDocDate(a.invoice_issue_date, locale),
            cells: [
              ...(withheld
                ? [
                    isZero(a.wht_amount) ? null : (
                      <span key="wht">
                        <MoneyDisplay value={a.wht_amount} />
                        {a.wht_certificate_no ? <span className="mono block text-[12px] text-[var(--muted)]">{a.wht_certificate_no}</span> : null}
                      </span>
                    ),
                  ]
                : []),
              <MoneyDisplay key="amount" value={a.amount} />,
            ],
          }))}
          foot={[
            { label: t("payments.cashReceived"), value: <MoneyDisplay value={receipt.amount_total} />, strong: true },
            ...(withheld
              ? [
                  { label: t("payments.wht"), value: <MoneyDisplay value={receipt.wht_total} /> },
                  { label: t("payments.settled"), value: <MoneyDisplay value={receipt.settled_total} /> },
                ]
              : []),
          ]}
          note={t("payments.notTaxInvoice")}
        />
        <Cards>
          <Section title={t("docPage.details")}>
            <Row label={t("payments.receivedDate")}>{formatDocDate(receipt.received_date, locale)}</Row>
            <Row label={t("payments.method")}>{methodLabel(t, receipt.method)}</Row>
            {receipt.reference ? (
              <Row label={t("payments.reference")}>
                <span className="mono">{receipt.reference}</span>
              </Row>
            ) : null}
          </Section>
          <AttachmentsSection type="PAYMENT_RECEIPT" id={receipt.id} status={receipt.status} card />
          <LedgerSection type="PAYMENT_RECEIPT" id={receipt.id} status={receipt.status} card />
          <Notes title={t("payments.notes")} text={receipt.notes} />
        </Cards>
      </FinancePage>
      {question}
    </>
  );
}
