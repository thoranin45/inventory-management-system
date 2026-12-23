"use client";

import * as React from "react";
import Link from "next/link";
import { Banknote, Pencil, X } from "lucide-react";
import { toast } from "sonner";

import { AttachmentsSection } from "@/components/documents/attachments";
import { FormFiles, useFormFiles } from "@/components/documents/form-files";
import { ConfirmAction, errorText } from "@/components/invoices/doc-parts";
import { METHOD_LABEL, methodLabel } from "@/components/payments/payment-parts";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Dialog } from "@/components/ui/dialog";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Select } from "@/components/ui/select";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/api/schemas/payments";
import { orderPaidInput, type OrderPayment, type PaymentState, type SalesOrderDetail } from "@/lib/api/schemas/sales";
import { isAdmin, type Role } from "@/lib/auth/permissions";
import { businessToday, formatDisplayDate, thaiDateHint } from "@/lib/business-date";
import { compareDecimals, subtractDecimals } from "@/lib/decimal";
import { formatMoney } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { useClearOrderPaid, useMarkOrderPaid } from "@/lib/query/sales";
import { cn } from "@/lib/utils";
import { Row, Section } from "./detail-parts";
import { detailInputCls, Labelled, SaveDialog } from "./order-details";

/**
 * "The customer has paid", marked on the order before there is an invoice, with
 * its slip. A reminder of our own: nothing is posted, and the receipt is still
 * recorded on the invoice after shipping.
 */

/** In the list: paid and in the books, or what the mark says: all of it, or a part. */
const CHIP: Record<PaymentState, { label: MessageKey; hint: MessageKey; color: string }> = {
  RECORDED: { label: "sales.paidRecorded", hint: "sales.paidRecordedHint", color: "bg-[var(--success-subtle)] text-[var(--success)]" },
  MARKED: {
    label: "sales.paidMarked",
    hint: "sales.paidMarkedHint",
    color: "border border-dashed border-[color-mix(in_srgb,var(--success)_55%,transparent)] text-[var(--success)]",
  },
  PART: {
    label: "sales.paidPart",
    hint: "sales.paidPartHint",
    color: "border border-dashed border-[color-mix(in_srgb,var(--warning)_55%,transparent)] text-[var(--warning)]",
  },
};

export function PaidChip({ state }: { state: PaymentState | null | undefined }) {
  const t = useT();
  if (!state) return null;
  const chip = CHIP[state];
  return (
    <span
      title={t(chip.hint)}
      className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-[6px] px-[6px] py-[1px] text-[11px] font-medium", chip.color)}
    >
      <Banknote aria-hidden className="h-3 w-3" />
      {t(chip.label)}
    </span>
  );
}

function PaidDialog({ order, payment, onClose }: { order: SalesOrderDetail; payment: OrderPayment; onClose: () => void }) {
  const { t, locale } = useI18n();
  const save = useMarkOrderPaid();
  const files = useFormFiles(undefined, order.id);
  const [amount, setAmount] = React.useState(payment.paid?.amount ?? payment.amount_due);
  const [paidOn, setPaidOn] = React.useState(payment.paid?.paid_on ?? businessToday());
  const [method, setMethod] = React.useState<PaymentMethod>((payment.paid?.method as PaymentMethod | undefined) ?? "TRANSFER");
  const [tried, setTried] = React.useState(false);
  const input = orderPaidInput.safeParse({ amount, paid_on: paidOn, method });
  const wrong = (name: "amount" | "paid_on") => tried && !input.success && input.error.issues.some((i) => i.path[0] === name);
  return (
    <SaveDialog
      title={t("sales.paidTitle")}
      description={t("sales.paidBody")}
      pending={save.isPending || files.isAttaching}
      onSave={async () => {
        setTried(true);
        if (!input.success) return false;
        await save.mutateAsync({ id: order.id, paid: input.data });
        await files.attachTo("SALES_ORDER", order.id);
      }}
      onClose={onClose}
    >
      <div className="grid gap-3 min-[560px]:grid-cols-2">
        <Labelled id="so-paid-amount" label={t("sales.paidAmount")} hint={t("sales.amountDueIs", { amount: formatMoney(payment.amount_due) })}>
          <input
            id="so-paid-amount"
            inputMode="decimal"
            className={cn(detailInputCls, "tabular-nums")}
            value={amount}
            aria-invalid={wrong("amount")}
            aria-describedby={wrong("amount") ? "so-paid-amount-err" : undefined}
            onChange={(e) => setAmount(e.currentTarget.value)}
          />
          {wrong("amount") ? (
            <span id="so-paid-amount-err" role="alert" className="text-[12px] text-[var(--danger)]">
              {t("sales.paidAmountWrong")}
            </span>
          ) : null}
        </Labelled>
        <Labelled id="so-paid-on" label={t("sales.paidOn")} hint={thaiDateHint(paidOn, locale)}>
          <DateInput id="so-paid-on" className="[&_.wc-field]:h-11" value={paidOn} max={businessToday()} onChange={setPaidOn} invalid={wrong("paid_on")} />
        </Labelled>
      </div>
      <Labelled id="so-paid-method" label={t("payments.method")}>
        <Select
          id="so-paid-method"
          value={method}
          onChange={(v) => setMethod(v as PaymentMethod)}
          options={PAYMENT_METHODS.map((m) => ({ value: m, label: t(METHOD_LABEL[m]) }))}
        />
      </Labelled>
      <FormFiles label={t("files.slipField")} files={files} disabled={save.isPending || files.isAttaching} slip />
    </SaveDialog>
  );
}

/** What was paid against what is due: nothing when they agree. */
function Difference({ due, paid }: { due: string; paid: string }) {
  const t = useT();
  const side = compareDecimals(paid, due);
  if (side === 0) return null;
  const amount = formatMoney(side < 0 ? subtractDecimals(due, paid, 2) : subtractDecimals(paid, due, 2));
  return <div className="text-[12px] text-[var(--warning)]">{t(side < 0 ? "sales.paidShort" : "sales.paidOver", { amount })}</div>;
}

export function PaymentSection({ order, role }: { order: SalesOrderDetail; role: Role }) {
  const { t, locale } = useI18n();
  const clear = useClearOrderPaid();
  const [editing, setEditing] = React.useState(false);
  const [clearing, setClearing] = React.useState(false);
  const payment = order.payment;
  if (!payment) return null; // an API from before the mark
  const admin = isAdmin(role);
  const cancelled = order.status.toUpperCase() === "CANCELLED";
  const { paid, receipts, state } = payment;
  if (cancelled && !paid && receipts.length === 0) return null;
  const canMark = admin && !cancelled && state !== "RECORDED";

  return (
    <>
      <Section title={t("sales.payment")}>
        <Row label={t("sales.amountDue")}>
          <MoneyDisplay value={payment.amount_due} />
        </Row>
        {paid ? (
          <Row label={t(state === "PART" ? "sales.paidPart" : "sales.paidMarked")}>
            <MoneyDisplay value={paid.amount} className="font-semibold" />
            <div className="text-[12px] text-[var(--muted)]">
              {[formatDisplayDate(paid.paid_on, locale), methodLabel(t, paid.method), paid.marked_by].filter(Boolean).join(" · ")}
            </div>
            <Difference due={payment.amount_due} paid={paid.amount} />
          </Row>
        ) : null}
        {receipts.length > 0 ? (
          <Row label={t("sales.paidReceipts")}>
            {receipts.map((r, i) => (
              <React.Fragment key={r.id}>
                {i > 0 ? ", " : null}
                {admin ? (
                  <Link href={`/payment-receipts?open=${r.id}`} className="mono text-[var(--accent)] underline-offset-2 hover:underline">
                    {r.receipt_number}
                  </Link>
                ) : (
                  <span className="mono">{r.receipt_number}</span>
                )}
              </React.Fragment>
            ))}
          </Row>
        ) : null}
        {state === "MARKED" || state === "PART" ? (
          <p className={cn("py-2 text-[12px]", cancelled ? "text-[var(--warning)]" : "text-[var(--muted)]")}>
            {t(cancelled ? "sales.paidCancelled" : "sales.paidNotPosted")}
          </p>
        ) : null}
        {canMark || (admin && paid) ? (
          <div className="flex flex-wrap justify-end">
            {admin && paid ? (
              <Button size="sm" variant="ghost" className="flex-none" onClick={() => setClearing(true)}>
                <X aria-hidden className="h-4 w-4" />
                {t("sales.paidClear")}
              </Button>
            ) : null}
            {canMark ? (
              <Button size="sm" variant="ghost" className="flex-none" onClick={() => setEditing(true)}>
                {paid ? <Pencil aria-hidden className="h-4 w-4" /> : <Banknote aria-hidden className="h-4 w-4" />}
                {t(paid ? "sales.paidChange" : "sales.paidMark")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </Section>

      {/* the slip, or the customer's own PO: finance files, so for admins */}
      {admin ? <AttachmentsSection type="SALES_ORDER" id={order.id} status={order.status} /> : null}

      <Dialog open={editing} onOpenChange={setEditing}>
        {editing ? <PaidDialog order={order} payment={payment} onClose={() => setEditing(false)} /> : null}
      </Dialog>
      <ConfirmAction
        open={clearing}
        onOpenChange={setClearing}
        title={t("sales.paidClearTitle")}
        body={t("sales.paidClearBody")}
        button={t("sales.paidClear")}
        danger
        busy={clear.isPending}
        error={clear.isError ? errorText(clear.error, t("common.somethingWrong")) : null}
        onConfirm={() =>
          clear.mutate(order.id, {
            onSuccess: () => {
              setClearing(false);
              toast.success(t("sales.paidCleared"));
            },
          })
        }
      />
    </>
  );
}
