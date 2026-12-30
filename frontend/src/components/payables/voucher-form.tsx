"use client";

import * as React from "react";
import { toast } from "sonner";

import { errorText } from "@/components/invoices/doc-parts";
import { PaymentBox, PaymentForm, type PaymentWords } from "@/components/payments/payment-box";
import type { ComboboxItem } from "@/components/ui/combobox";
import { Dialog } from "@/components/ui/dialog";
import type { BankMoney } from "@/lib/api/schemas/bank";
import { toVoucherPayload, type VoucherDetail } from "@/lib/api/schemas/payables";
import { useLinger } from "@/lib/hooks/use-linger";
import { useT } from "@/lib/i18n/client";
import { useRecordVoucher } from "@/lib/query/payables";
import { billRef, SupplierPicker, useOpenBills } from "./payables-parts";

/** Who is paid, and for which of their bills (null: they are chosen in the box). */
export type VoucherPreset = { supplierId: number; supplierName: string | null; billId: number | null };
/** Opened from a bank transaction: its day and amount are fixed, and saving matches the two. */
export type BankVoucher = { money: BankMoney; billIds: number[] };

const WORDS: PaymentWords = {
  title: "payables.newVoucherTitle",
  documents: "payables.billsToPay",
  several: "payables.severalBills",
  amount: "payables.amountPaid",
  amountOf: "payables.amountOf",
  amountMissing: "payables.enterAnAmount",
  amountFirst: "payables.amountFirst",
  method: "payables.howPaid",
  day: "payables.paidDate",
  withheld: "payables.whtSection",
  withheldHint: "payables.whtHint",
  others: "payables.otherBills",
  cash: "payables.cashPaid",
  settled: "payables.settled",
  onSave: "payables.issuedOnSave",
  save: "payables.recordVoucher",
  pickParty: "payables.pickSupplier",
  loading: "payables.loadingOpen",
  nothingOpen: "payables.nothingOpen",
};

function VoucherBox({ preset: givenPreset, bank: givenBank, onCancel, onSaved, onOpenVoucher }: {
  preset: VoucherPreset | null;
  bank: BankVoucher | null;
  onCancel: () => void;
  onSaved: (voucher: VoucherDetail) => void;
  onOpenVoucher?: (id: number) => void;
}) {
  const t = useT();
  const record = useRecordVoucher();
  // as it was opened, also while it fades out after what opened it has moved on
  const [{ preset, bank }] = React.useState({ preset: givenPreset, bank: givenBank });
  const [supplier, setSupplier] = React.useState<ComboboxItem | null>(
    preset ? { id: preset.supplierId, label: preset.supplierName ?? `#${preset.supplierId}` } : null,
  );
  const open = useOpenBills(supplier?.id ?? null);
  return (
    <PaymentBox
      words={WORDS}
      party={supplier}
      picker={preset ? undefined : <SupplierPicker id="pv-supplier" value={supplier} onPick={setSupplier} />}
      asked={bank?.billIds ?? (preset?.billId ? [preset.billId] : [])}
      fromBank={bank !== null}
      open={{
        ...open,
        documents: open.data?.items.map((bill) => ({
          ...bill,
          number: billRef(t, bill),
          under: bill.supplier_invoice_no ? t("payables.theirRef", { ref: bill.supplier_invoice_no }) : undefined,
        })),
      }}
    >
      {({ partyId, documents, focus }) => (
        <PaymentForm
          words={WORDS}
          documents={documents}
          focus={focus}
          bank={bank?.money ?? null}
          filesFor="PAYMENT_VOUCHER"
          record={record}
          save={(form, requestId, attach) =>
            record.mutate(
              { ...toVoucherPayload(partyId, form, requestId), ...(bank ? { bank_transaction_id: bank.money.transactionId } : {}) },
              {
                onSuccess: async (data) => {
                  toast.success(
                    t("payments.recordedToast", { number: data.voucher_number }),
                    onOpenVoucher ? { action: { label: t("docPage.openVoucher"), onClick: () => onOpenVoucher(data.id) } } : undefined,
                  );
                  await attach(data.id);
                  onSaved(data);
                },
                onError: (error) => toast.error(t("payables.payFailed"), { description: errorText(error, t("sales.somethingWrong")).message }),
              },
            )
          }
          onCancel={onCancel}
        />
      )}
    </PaymentBox>
  );
}

/** Pays a supplier's bills, which issues a payment voucher at once: a short job, in the middle of the screen. */
export function VoucherDialog({ open, onOpenChange, preset, bank = null, onSaved, onOpenVoucher }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  preset: VoucherPreset | null;
  bank?: BankVoucher | null;
  onSaved: (voucher: VoucherDetail) => void;
  /** offered in the message that it is recorded, where saving doesn't lead to the voucher */
  onOpenVoucher?: (id: number) => void;
}) {
  const shown = useLinger(open);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {shown ? <VoucherBox key={shown} preset={preset} bank={bank} onCancel={() => onOpenChange(false)} onSaved={onSaved} onOpenVoucher={onOpenVoucher} /> : null}
    </Dialog>
  );
}
