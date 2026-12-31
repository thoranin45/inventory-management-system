"use client";

import * as React from "react";
import { toast } from "sonner";

import { errorText } from "@/components/invoices/doc-parts";
import type { ComboboxItem } from "@/components/ui/combobox";
import { Dialog } from "@/components/ui/dialog";
import type { BankMoney } from "@/lib/api/schemas/bank";
import type { InvoiceRow } from "@/lib/api/schemas/invoices";
import { PAYMENT_METHODS, toReceiptPayload, type ReceiptDetail } from "@/lib/api/schemas/payments";
import { compareDecimals } from "@/lib/decimal";
import { formatDocDate, formatMoney } from "@/lib/format";
import { useLinger } from "@/lib/hooks/use-linger";
import { useI18n } from "@/lib/i18n/client";
import { useRecordPayment } from "@/lib/query/payments";
import { PaymentBox, PaymentForm, type OpenDocument, type PaymentWords } from "./payment-box";
import { CustomerPicker, useOpenInvoices } from "./payment-parts";

/** Who pays, and which of their invoices (none: they are chosen in the box). */
export type PaymentPreset = { customerId: number; customerName: string | null; invoiceIds: number[] };
/** Opened from a bank transaction: its day and amount are fixed, and saving matches the two. */
export type BankReceipt = { money: BankMoney; invoiceIds: number[] };
/** The customer told the shop of this money with a slip; it is kept with the receipt, so it is not attached here. */
export type NoticedPayment = { id: number; reference: string | null };

const WORDS: PaymentWords = {
  title: "payments.newTitle",
  documents: "payments.invoicesToPay",
  several: "payments.severalInvoices",
  amount: "payments.amount",
  amountOf: "payments.amountOf",
  amountMissing: "payments.enterAnAmount",
  amountFirst: "payments.amountFirst",
  method: "payments.howPaid",
  day: "payments.receivedDate",
  withheld: "payments.whtSection",
  withheldHint: "payments.whtHint",
  others: "payments.otherInvoices",
  cash: "payments.cashReceived",
  settled: "payments.settled",
  onSave: "payments.issuedOnSave",
  save: "payments.record",
  pickParty: "payments.pickCustomer",
  loading: "payments.loadingOpen",
  nothingOpen: "payments.nothingOpen",
};

type OpenInvoice = InvoiceRow & OpenDocument;
type Saved = {
  notice: NoticedPayment | null;
  onCancel: () => void;
  onSaved: (receipt: ReceiptDetail) => void;
  onOpenReceipt?: (id: number) => void;
};

function ReceiptForm({ customerId, invoices, focus, bank, notice, onCancel, onSaved, onOpenReceipt }: {
  customerId: number;
  invoices: OpenInvoice[];
  focus: number[];
  bank: BankMoney | null;
} & Saved) {
  const { t, locale } = useI18n();
  const record = useRecordPayment();
  // The order was marked as paid before it had an invoice: start from what the mark says.
  const focused = bank ? undefined : invoices.find((inv) => focus.includes(inv.id));
  const told = focused?.order_paid && Number(focused.paid_total ?? 0) === 0 ? focused.order_paid : null;
  return (
    <PaymentForm
      words={WORDS}
      documents={invoices}
      focus={focus}
      bank={bank}
      start={{
        paid_on: told?.paid_on,
        method: PAYMENT_METHODS.find((m) => m === told?.method),
        reference: notice?.reference ?? undefined,
        amount: focused && told && compareDecimals(told.amount, focused.balance) < 0 ? told.amount : undefined,
      }}
      intro={
        told ? (
          <p className="rounded-[var(--r-md)] bg-[var(--accent-subtle)] px-3 py-2 text-[13px]">
            {t("payments.orderPaid", {
              order: focused?.sales_order_number ?? "",
              amount: formatMoney(told.amount),
              date: formatDocDate(told.paid_on, locale),
            })}
          </p>
        ) : null
      }
      slipKept={notice ? <p className="text-[12px] text-[var(--muted)]">{t("paymentNotices.slipKept")}</p> : undefined}
      filesFor="PAYMENT_RECEIPT"
      record={record}
      save={(form, requestId, attach) =>
        record.mutate(
          {
            ...toReceiptPayload(customerId, form, requestId),
            ...(bank ? { bank_transaction_id: bank.transactionId } : {}),
            ...(notice ? { payment_notice_id: notice.id } : {}),
          },
          {
            onSuccess: async (data) => {
              toast.success(
                t("payments.recordedToast", { number: data.receipt_number }),
                onOpenReceipt ? { action: { label: t("docPage.openReceipt"), onClick: () => onOpenReceipt(data.id) } } : undefined,
              );
              await attach(data.id);
              onSaved(data);
            },
            onError: (error) => toast.error(t("payments.recordFailed"), { description: errorText(error, t("sales.somethingWrong")).message }),
          },
        )
      }
      onCancel={onCancel}
    />
  );
}

function ReceiptBox({ preset: givenPreset, bank: givenBank, ...rest }: { preset: PaymentPreset | null; bank: BankReceipt | null } & Saved) {
  // as it was opened, also while it fades out after what opened it has moved on
  const [{ preset, bank }] = React.useState({ preset: givenPreset, bank: givenBank });
  const [customer, setCustomer] = React.useState<ComboboxItem | null>(
    preset ? { id: preset.customerId, label: preset.customerName ?? `#${preset.customerId}` } : null,
  );
  const open = useOpenInvoices(customer?.id ?? null);
  return (
    <PaymentBox<OpenInvoice>
      words={WORDS}
      party={customer}
      picker={preset ? undefined : <CustomerPicker id="rc-customer" value={customer} onPick={setCustomer} />}
      asked={bank?.invoiceIds ?? preset?.invoiceIds ?? []}
      fromBank={bank !== null}
      open={{ ...open, documents: open.data?.items.map((inv) => ({ ...inv, number: inv.invoice_number ?? `#${inv.id}` })) }}
    >
      {({ partyId, documents, focus }) => <ReceiptForm customerId={partyId} invoices={documents} focus={focus} bank={bank?.money ?? null} {...rest} />}
    </PaymentBox>
  );
}

/** Records a payment, which issues a receipt at once: a short job, in the middle of the screen. */
export function PaymentDialog({ open, onOpenChange, preset, bank = null, notice = null, onSaved, onOpenReceipt }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  preset: PaymentPreset | null;
  bank?: BankReceipt | null;
  notice?: NoticedPayment | null;
  onSaved: (receipt: ReceiptDetail) => void;
  /** offered in the message that it is recorded, where saving doesn't lead to the receipt */
  onOpenReceipt?: (id: number) => void;
}) {
  const shown = useLinger(open);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {shown ? <ReceiptBox key={shown} preset={preset} bank={bank} notice={notice} onCancel={() => onOpenChange(false)} onSaved={onSaved} onOpenReceipt={onOpenReceipt} /> : null}
    </Dialog>
  );
}
