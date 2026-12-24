"use client";

import * as React from "react";
import { toast } from "sonner";

import { DocTrail } from "@/components/document-page/doc-trail";
import { linkedNumber } from "@/components/document-page/kinds";
import { AttachmentsSection } from "@/components/documents/attachments";
import { LedgerSection } from "@/components/gl/ledger-section";
import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Banner, ErrorState, LoadingState } from "@/components/ui/states";
import { ConfirmAction, errorText, FinanceStatusBadge, Row, Section } from "@/components/invoices/doc-parts";
import { voucherActions, type VoucherDetail } from "@/lib/api/schemas/payables";
import { formatDocDate } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { useVoidVoucher, useVoucher } from "@/lib/query/payables";
import { methodLabel } from "@/components/payments/payment-parts";
import { billRef } from "./payables-parts";
import { DocPreview, previewLabel, previewVersion } from "@/components/documents/doc-preview";
import { EmailDocumentButton } from "@/components/integrations/document-email";
import { canEmail } from "@/lib/api/schemas/integrations";

function VoucherActions({ voucher }: { voucher: VoucherDetail }) {
  const t = useT();
  const allowed = voucherActions(voucher.status);
  const voidMut = useVoidVoucher();
  const [confirming, setConfirming] = React.useState(false);

  const confirm = (reason: string) =>
    voidMut.mutate(
      { id: voucher.id, reason },
      {
        onSuccess: (data) => {
          setConfirming(false);
          toast.success(t("payments.voidedToast", { number: data.voucher_number }));
        },
        onError: (error) => toast.error(t("payments.actionFailed"), { description: errorText(error, t("sales.somethingWrong")).message }),
      },
    );

  return (
    <div className="flex flex-wrap items-center gap-2">
      <DocPreview
        docs={[
          {
            key: `pv-${voucher.id}`,
            label: previewLabel(t, "voucher", voucher.voucher_number),
            path: `/api/bff/payment-vouchers/${voucher.id}/pdf`,
            version: previewVersion(voucher.status),
          },
        ]}
      />
      {canEmail("payment_voucher", voucher.status) ? <EmailDocumentButton kind="payment_voucher" docId={voucher.id} /> : null}
      {allowed.void ? <Button variant="danger" onClick={() => setConfirming(true)}>{t("payments.void")}</Button> : null}
      <ConfirmAction
        open={confirming}
        onOpenChange={setConfirming}
        title={t("payments.voidTitle", { ref: voucher.voucher_number })}
        body={t("payables.voidVoucherBody")}
        button={t("payments.void")}
        danger
        needsReason
        reasonLabel={t("payments.voidReason")}
        busy={voidMut.isPending}
        error={voidMut.isError ? errorText(voidMut.error, "") : null}
        onConfirm={confirm}
      />
    </div>
  );
}

function DetailBody({ id, onOpenBill }: { id: number; onOpenBill: (billId: number) => void }) {
  const { t, locale } = useI18n();
  const query = useVoucher(id);
  if (query.isLoading) return <LoadingState label={t("payables.loadingVoucher")} />;
  if (query.isError || !query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const pv = query.data;
  const hasWht = pv.wht_total !== "0.00";

  return (
    <div className="wc-detail flex flex-col gap-5">
      <DocTrail inPanel stop={{ kind: "PAYMENT_VOUCHER", id: pv.id, number: linkedNumber(t, { id: pv.id, number: pv.voucher_number }) }} />
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="mono text-[16px] font-semibold">{pv.voucher_number}</div>
          <div className="text-[13px] text-[var(--muted)]">{pv.supplier_name ?? "—"}</div>
        </div>
        <FinanceStatusBadge status={pv.status} />
      </div>
      {pv.status === "VOID" && pv.void_reason ? <Banner tone="info" title={t("payments.voidedBecause", { reason: pv.void_reason })} /> : null}

      <VoucherActions voucher={pv} />

      <Section title={t("sales.summary")}>
        <Row label={t("payables.paidDate")}>{formatDocDate(pv.paid_date, locale)}</Row>
        <Row label={t("payments.method")}>{methodLabel(t, pv.method)}</Row>
        {pv.reference ? <Row label={t("payments.reference")}><span className="mono">{pv.reference}</span></Row> : null}
      </Section>

      <Section title={t("payables.billsPaid")}>
        {pv.allocations.map((a) => (
          <div key={a.id} className="border-b border-[var(--border)] py-2 text-[13px] last:border-b-0">
            <div className="flex items-baseline justify-between gap-3">
              <button type="button" className="mono underline" onClick={() => onOpenBill(a.supplier_bill_id)}>
                {billRef(t, { id: a.supplier_bill_id, bill_number: a.bill_number })}
              </button>
              <MoneyDisplay value={a.amount} className="font-semibold" />
            </div>
            {a.wht_amount !== "0.00" ? (
              <div className="flex items-baseline justify-between gap-3 text-[12px] text-[var(--muted)]">
                <span>{a.wht_certificate_no ? t("payments.whtWithCert", { cert: a.wht_certificate_no }) : t("payments.wht")}</span>
                <MoneyDisplay value={a.wht_amount} />
              </div>
            ) : null}
          </div>
        ))}
      </Section>

      <Section title={t("invoices.totals")}>
        <Row label={t("payables.cashPaid")}><MoneyDisplay value={pv.amount_total} className="font-semibold" /></Row>
        {hasWht ? (
          <>
            <Row label={t("payments.wht")}><MoneyDisplay value={pv.wht_total} /></Row>
            <Row label={t("payables.settled")}><MoneyDisplay value={pv.settled_total} /></Row>
          </>
        ) : null}
      </Section>

      <AttachmentsSection type="PAYMENT_VOUCHER" id={pv.id} status={pv.status} />

      <LedgerSection type="PAYMENT_VOUCHER" id={pv.id} status={pv.status} />

      {pv.notes ? (
        <Section title={t("payments.notes")}>
          <p className="whitespace-pre-line py-2 text-[13px]">{pv.notes}</p>
        </Section>
      ) : null}
      <p className="text-[12px] text-[var(--muted)]">{t("payables.voucherNote")}</p>
    </div>
  );
}

export function VoucherDetailDrawer({ id, open, onOpenChange, onOpenBill }: {
  id: number | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onOpenBill: (billId: number) => void;
}) {
  const t = useT();
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent title={t("payables.voucherDetailTitle")}>
        {id !== null ? <DetailBody key={id} id={id} onOpenBill={onOpenBill} /> : null}
      </DrawerContent>
    </Drawer>
  );
}
