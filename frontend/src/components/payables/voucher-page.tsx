"use client";

import { Ban } from "lucide-react";

import { DocumentsTable } from "@/components/document-page/documents-table";
import { FinanceDocument, FinancePage, useAdminId, useSteps, type StepWords } from "@/components/document-page/finance-page";
import type { MenuEntry } from "@/components/document-page/frame";
import { Folded, Notes, Sections, type Fact } from "@/components/document-page/parts";
import { AttachmentsSection } from "@/components/documents/attachments";
import { previewLabel, previewVersion } from "@/components/documents/doc-preview";
import { LedgerSection } from "@/components/gl/ledger-section";
import { FinanceStatusBadge } from "@/components/invoices/doc-parts";
import { methodLabel } from "@/components/payments/payment-parts";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Banner } from "@/components/ui/states";
import { voucherActions, type VoucherDetail } from "@/lib/api/schemas/payables";
import { isZero } from "@/lib/decimal";
import { formatDocDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useVoidVoucher, useVoucher } from "@/lib/query/payables";
import { billRef } from "./payables-parts";

const WORDS: Record<"void", StepWords> = {
  void: {
    title: "payments.voidTitle",
    body: "payables.voidVoucherBody",
    button: "payments.void",
    done: "payments.voidedToast",
    danger: true,
    reason: "payments.voidReason",
  },
};

/** `/payment-vouchers/{id}`: a payment voucher on one page. It is issued as it is recorded, so it has no steps. */
export function VoucherPage({ id }: { id: number }) {
  return (
    <FinanceDocument kind="PAYMENT_VOUCHER" id={id} query={useVoucher(useAdminId(id))}>
      {(voucher) => <Loaded voucher={voucher} />}
    </FinanceDocument>
  );
}

function Loaded({ voucher }: { voucher: VoucherDetail }) {
  const { t, locale } = useI18n();
  const voidVoucher = useVoidVoucher();
  const { ask, question } = useSteps({
    words: WORDS,
    failed: "payments.actionFailed",
    reference: voucher.voucher_number,
    run: async (_, reason) => ({ number: (await voidVoucher.mutateAsync({ id: voucher.id, reason })).voucher_number }),
  });
  const danger: MenuEntry[] = voucherActions(voucher.status).void ? [{ label: t("payments.void"), icon: Ban, onSelect: () => ask("void"), danger: true }] : [];

  const withheld = !isZero(voucher.wht_total);
  const facts: Fact[] = [
    { label: t("payables.paidDate"), value: formatDocDate(voucher.paid_date, locale) },
    { label: t("payments.method"), value: methodLabel(t, voucher.method) },
    { label: t("payments.reference"), value: voucher.reference ? <span className="mono">{voucher.reference}</span> : null },
  ];
  return (
    <>
      <FinancePage
        stop={{ kind: "PAYMENT_VOUCHER", id: voucher.id, number: voucher.voucher_number }}
        status={voucher.status}
        badge={<FinanceStatusBadge status={voucher.status} />}
        party={voucher.supplier_name ?? "—"}
        total={{ label: t("payables.cashPaid"), value: <MoneyDisplay value={voucher.amount_total} /> }}
        docs={[
          {
            key: `pv-${voucher.id}`,
            label: previewLabel(t, "voucher", voucher.voucher_number),
            path: `/api/bff/payment-vouchers/${voucher.id}/pdf`,
            version: previewVersion(voucher.status),
          },
        ]}
        banner={
          voucher.status === "VOID" && voucher.void_reason ? <Banner tone="info" title={t("payments.voidedBecause", { reason: voucher.void_reason })} /> : null
        }
        next={t(voucher.status === "VOID" ? "docPage.voidDone" : "docPage.voucherDone")}
        danger={danger}
        facts={facts}
      >
        <DocumentsTable
          title={t("payables.billsPaid")}
          kind="SUPPLIER_BILL"
          columns={withheld ? [t("payments.wht"), t("payables.amountPaid")] : [t("payables.amountPaid")]}
          rows={voucher.allocations.map((a) => ({
            id: a.id,
            documentId: a.supplier_bill_id,
            number: billRef(t, { id: a.supplier_bill_id, bill_number: a.bill_number }),
            under: a.supplier_invoice_no ? t("payables.theirRef", { ref: a.supplier_invoice_no }) : null,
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
            { label: t("payables.cashPaid"), value: <MoneyDisplay value={voucher.amount_total} />, strong: true },
            ...(withheld
              ? [
                  { label: t("payments.wht"), value: <MoneyDisplay value={voucher.wht_total} /> },
                  { label: t("payables.settled"), value: <MoneyDisplay value={voucher.settled_total} /> },
                ]
              : []),
          ]}
          note={withheld ? t("payables.voucherNote") : undefined}
        />
        <Sections>
          <Notes title={t("payments.notes")} text={voucher.notes} />
          <AttachmentsSection type="PAYMENT_VOUCHER" id={voucher.id} status={voucher.status} card />
        </Sections>
        <Folded>
          <LedgerSection type="PAYMENT_VOUCHER" id={voucher.id} status={voucher.status} card />
        </Folded>
      </FinancePage>
      {question}
    </>
  );
}
