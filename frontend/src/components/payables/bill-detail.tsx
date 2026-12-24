"use client";

import * as React from "react";
import { toast } from "sonner";

import { DocLink, DocTrail } from "@/components/document-page/doc-trail";
import { linkedNumber } from "@/components/document-page/kinds";
import { AttachmentsSection } from "@/components/documents/attachments";
import { LedgerSection } from "@/components/gl/ledger-section";
import { accountName } from "@/components/gl/parts";
import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { LineQuantityPrice } from "@/components/orders/unit-quantity";
import { Banner, ErrorState, LoadingState } from "@/components/ui/states";
import { ConfirmAction, errorText, FinanceStatusBadge, Row, Section } from "@/components/invoices/doc-parts";
import { methodLabel, PaymentStatusBadge } from "@/components/payments/payment-parts";
import { billActions, type BillDetail } from "@/lib/api/schemas/payables";
import { formatDocDate } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { useBill, useBillAction, useDeleteBillDraft } from "@/lib/query/payables";
import { billRef } from "./payables-parts";

type Pending = "issue" | "void" | "delete" | null;

function BillActions({ bill, onEdit, onPay, onDeleted }: {
  bill: BillDetail;
  onEdit: (bill: BillDetail) => void;
  onPay: (bill: BillDetail) => void;
  onDeleted: () => void;
}) {
  const t = useT();
  const allowed = billActions(bill.status, bill.paid_total !== "0.00", bill.balance !== "0.00" && !bill.balance.startsWith("-"));
  const action = useBillAction();
  const del = useDeleteBillDraft();
  const [pending, setPending] = React.useState<Pending>(null);
  const ref = billRef(t, bill);

  const confirm = (reason: string) => {
    if (pending === "delete") {
      del.mutate(bill.id, {
        onSuccess: () => {
          setPending(null);
          toast.success(t("payables.deletedToast"));
          onDeleted();
        },
      });
      return;
    }
    if (!pending) return;
    action.mutate(
      { id: bill.id, action: pending, reason: pending === "void" ? reason : undefined },
      {
        onSuccess: (data) => {
          setPending(null);
          toast.success(t(pending === "issue" ? "payables.issuedToast" : "payables.voidedToast", { number: data.bill_number ?? "" }));
        },
        onError: (error) => toast.error(t("payables.actionFailed"), { description: errorText(error, t("sales.somethingWrong")).message }),
      },
    );
  };
  const mutationError = pending === "delete" ? del.error : action.error;
  const failed = pending === "delete" ? del.isError : action.isError;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {allowed.issue ? <Button variant="primary" onClick={() => setPending("issue")}>{t("payables.issue")}</Button> : null}
      {allowed.pay ? <Button variant="primary" onClick={() => onPay(bill)}>{t("payables.payBill")}</Button> : null}
      {allowed.edit ? <Button variant="secondary" onClick={() => onEdit(bill)}>{t("payables.edit")}</Button> : null}
      {allowed.void ? <Button variant="danger" onClick={() => setPending("void")}>{t("payables.void")}</Button> : null}
      {allowed.remove ? <Button variant="danger" onClick={() => setPending("delete")}>{t("payables.delete")}</Button> : null}
      <ConfirmAction
        open={pending !== null}
        onOpenChange={(open) => (open ? undefined : setPending(null))}
        title={pending ? t(`payables.${pending}Title`, { ref }) : ""}
        body={pending ? t(`payables.${pending}Body`) : ""}
        button={pending === "issue" ? t("payables.issue") : pending === "void" ? t("payables.void") : t("payables.delete")}
        danger={pending !== "issue"}
        needsReason={pending === "void"}
        reasonLabel={t("payments.voidReason")}
        busy={action.isPending || del.isPending}
        error={failed ? errorText(mutationError, "") : null}
        onConfirm={confirm}
      />
    </div>
  );
}

function DetailBody({ id, onEdit, onPay, onOpenVoucher, onDeleted }: {
  id: number;
  onEdit: (bill: BillDetail) => void;
  onPay: (bill: BillDetail) => void;
  onOpenVoucher: (voucherId: number) => void;
  onDeleted: () => void;
}) {
  const { t, locale } = useI18n();
  const query = useBill(id);
  if (query.isLoading) return <LoadingState label={t("payables.loadingBill")} />;
  if (query.isError || !query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const bill = query.data;
  const issued = bill.status !== "DRAFT";

  return (
    <div className="wc-detail flex flex-col gap-5">
      <DocTrail inPanel stop={{ kind: "SUPPLIER_BILL", id: bill.id, number: linkedNumber(t, { id: bill.id, number: bill.bill_number }) }} />
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="mono text-[16px] font-semibold">{billRef(t, bill)}</div>
          <div className="text-[13px] text-[var(--muted)]">{bill.supplier_name ?? "—"}</div>
        </div>
        <div className="flex flex-col items-end gap-1">
          <FinanceStatusBadge status={bill.status} overdue={bill.is_overdue} />
          <PaymentStatusBadge status={bill.payment_status} />
        </div>
      </div>
      {bill.status === "VOID" && bill.void_reason ? <Banner tone="info" title={t("payments.voidedBecause", { reason: bill.void_reason })} /> : null}

      <BillActions bill={bill} onEdit={onEdit} onPay={onPay} onDeleted={onDeleted} />

      <Section title={t("sales.summary")}>
        <Row label={t("payables.supplierInvoiceNo")}>
          {bill.supplier_invoice_no ? <span className="mono">{bill.supplier_invoice_no}</span> : "—"}
        </Row>
        <Row label={t("payables.supplierInvoiceDate")}>{formatDocDate(bill.supplier_invoice_date, locale)}</Row>
        {bill.po_number && bill.purchase_order_id ? (
          <Row label={t("payables.purchaseOrder")}>
            <DocLink className="mono underline" stop={{ kind: "PURCHASE_ORDER", id: bill.purchase_order_id }}>
              {bill.po_number}
            </DocLink>
          </Row>
        ) : null}
        <Row label={t("payables.creditDays")}>{t("payables.daysN", { n: bill.credit_days })}</Row>
        {issued ? <Row label={t("payables.billDate")}>{formatDocDate(bill.bill_date, locale)}</Row> : null}
        {issued ? <Row label={t("payables.dueDate")}>{formatDocDate(bill.due_date, locale)}</Row> : null}
      </Section>

      <Section title={t("payables.lines")}>
        {bill.items.map((item) => (
          <div key={item.id} className="border-b border-[var(--border)] py-2 text-[13px] last:border-b-0">
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-medium">{item.description}</span>
              <MoneyDisplay value={item.line_total} className="font-semibold" />
            </div>
            <div className="text-[12px] text-[var(--muted)]">
              <LineQuantityPrice item={item} />
              {item.expense_account ? <> · {t("payables.expense")}: {accountName(item.expense_account, locale)}</> : null}
            </div>
          </div>
        ))}
      </Section>

      <Section title={t("invoices.totals")}>
        <Row label={t("payables.subtotal")}><MoneyDisplay value={bill.subtotal} /></Row>
        {bill.discount_amount !== "0.00" ? <Row label={t("payables.discount")}><MoneyDisplay value={bill.discount_amount} /></Row> : null}
        {bill.vat_amount !== "0.00" ? <Row label={t("payables.vat")}><MoneyDisplay value={bill.vat_amount} /></Row> : null}
        <Row label={t("payables.grandTotal")}><MoneyDisplay value={bill.grand_total} className="font-semibold" /></Row>
        {bill.status === "ISSUED" ? (
          <>
            <Row label={t("payables.paid")}><MoneyDisplay value={bill.paid_total} /></Row>
            <Row label={t("payments.balanceLabel")}><MoneyDisplay value={bill.balance} className="font-semibold" /></Row>
          </>
        ) : null}
      </Section>

      {bill.payments.length > 0 ? (
        <Section title={t("payables.payments")}>
          {bill.payments.map((p) => (
            <div key={`${p.id}`} className="border-b border-[var(--border)] py-2 text-[13px] last:border-b-0">
              <div className="flex items-baseline justify-between gap-3">
                <button type="button" className="mono underline" onClick={() => onOpenVoucher(p.id)}>
                  {p.voucher_number}
                </button>
                <MoneyDisplay value={p.amount} className={p.status === "VOID" ? "line-through text-[var(--muted)]" : "font-semibold"} />
              </div>
              <div className="flex items-baseline justify-between gap-3 text-[12px] text-[var(--muted)]">
                <span>{formatDocDate(p.paid_date, locale)} · {methodLabel(t, p.method)}</span>
                {p.status === "VOID" ? <FinanceStatusBadge status="VOID" /> : p.wht_amount !== "0.00" ? (
                  <span>{t("payments.wht")} <MoneyDisplay value={p.wht_amount} /></span>
                ) : null}
              </div>
            </div>
          ))}
        </Section>
      ) : null}

      <AttachmentsSection type="SUPPLIER_BILL" id={bill.id} status={bill.status} />

      <LedgerSection type="SUPPLIER_BILL" id={bill.id} status={bill.status} />

      {bill.notes ? (
        <Section title={t("payments.notes")}>
          <p className="whitespace-pre-line py-2 text-[13px]">{bill.notes}</p>
        </Section>
      ) : null}
      {bill.status === "DRAFT" ? <p className="text-[12px] text-[var(--muted)]">{t("payables.draftNote")}</p> : null}
    </div>
  );
}

export function BillDetailDrawer({ id, open, onOpenChange, onEdit, onPay, onOpenVoucher }: {
  id: number | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onEdit: (bill: BillDetail) => void;
  onPay: (bill: BillDetail) => void;
  onOpenVoucher: (voucherId: number) => void;
}) {
  const t = useT();
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent title={t("payables.billDetailTitle")}>
        {id !== null ? (
          <DetailBody key={id} id={id} onEdit={onEdit} onPay={onPay} onOpenVoucher={onOpenVoucher} onDeleted={() => onOpenChange(false)} />
        ) : null}
      </DrawerContent>
    </Drawer>
  );
}
