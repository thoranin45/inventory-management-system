"use client";

import * as React from "react";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import type { ComboboxItem } from "@/components/ui/combobox";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { DateInput } from "@/components/ui/date-input";
import { Select } from "@/components/ui/select";
import { BankMoneyNote, isBankAmount } from "@/components/bank/bank-money-note";
import { FormFiles, useFormFiles } from "@/components/documents/form-files";
import { ActionError } from "@/components/orders/order-dialog-parts";
import { errorText, Field, inputCls } from "@/components/invoices/doc-parts";
import { isApiError } from "@/lib/api/errors";
import type { BankMoney } from "@/lib/api/schemas/bank";
import {
  toVoucherPayload,
  voucherFormInput,
  type BillRow,
  type VoucherDetail,
  type VoucherForm,
} from "@/lib/api/schemas/payables";
import { addMoney, newClientRequestId, PAYMENT_METHODS } from "@/lib/api/schemas/payments";
import { businessToday, thaiDateHint } from "@/lib/business-date";
import { sumDecimals } from "@/lib/decimal";
import { formatDocDate } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { useRecordVoucher } from "@/lib/query/payables";
import { METHOD_LABEL } from "@/components/payments/payment-parts";
import { WhtHelper } from "@/components/payments/wht-helper";
import { billRef, SupplierPicker, useOpenBills } from "./payables-parts";

export type VoucherPreset = { supplierId: number; supplierName: string | null; billId: number | null };
/** Opened from a bank transaction: its day and amount are fixed, and saving matches the two. */
export type BankVoucher = { money: BankMoney; billIds: number[] };

const MONEY_RE = /^\d{1,12}(\.\d{1,2})?$/;
const asMoney = (v: string | undefined) => (v && MONEY_RE.test(v.trim()) ? v.trim() : "0");

function LinesForm({ supplierId, bills, focusBillIds, bank, onCancel, onSaved }: {
  supplierId: number;
  bills: BillRow[];
  focusBillIds: number[];
  bank: BankMoney | null;
  onCancel: () => void;
  onSaved: (voucher: VoucherDetail) => void;
}) {
  const { t, locale } = useI18n();
  const record = useRecordVoucher();
  // One key per opened form: a double click or a retry after a lost response returns the same voucher.
  const [requestId] = React.useState(newClientRequestId);
  const { control, register, handleSubmit, formState, getValues, setValue, trigger } = useForm<VoucherForm>({
    resolver: zodResolver(voucherFormInput),
    defaultValues: {
      supplier_id: supplierId,
      paid_date: bank?.day ?? businessToday(),
      method: "TRANSFER",
      reference: "",
      notes: "",
      lines: bills.map((bill) => ({
        supplier_bill_id: bill.id,
        balance: bill.balance,
        amount: focusBillIds.includes(bill.id) ? bill.balance : "",
        wht_amount: "",
        wht_certificate_no: "",
      })),
    },
  });
  const files = useFormFiles((reference) => {
    if (!getValues("reference")?.trim()) setValue("reference", reference, { shouldValidate: true });
  });
  const { fields } = useFieldArray({ control, name: "lines" });
  const watched = useWatch({ control, name: "lines" }) ?? [];
  const paidDate = useWatch({ control, name: "paid_date" });
  const cash = sumDecimals(watched.map((l) => asMoney(l?.amount)), 2);
  const wht = sumDecimals(watched.map((l) => asMoney(l?.wht_amount)), 2);
  const errors = formState.errors;
  const busy = record.isPending || files.isAttaching;
  const linesError = errors.lines?.message ?? errors.lines?.root?.message;

  const onSubmit = (values: VoucherForm) =>
    record.mutate({ ...toVoucherPayload(values, requestId), ...(bank ? { bank_transaction_id: bank.transactionId } : {}) }, {
      onSuccess: async (data) => {
        toast.success(t("payments.recordedToast", { number: data.voucher_number }));
        await files.attachTo("PAYMENT_VOUCHER", data.id);
        onSaved(data);
      },
      onError: (error) => toast.error(t("payables.payFailed"), { description: errorText(error, t("sales.somethingWrong")).message }),
    });
  const apiErr = record.isError && isApiError(record.error) ? record.error : null;

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="wc-form flex flex-col gap-4" noValidate aria-label={t("payables.newVoucherTitle")}>
      {bank ? <BankMoneyNote bank={bank} cash={cash} /> : null}
      <div className="grid grid-cols-2 gap-3">
        <Field label={t("payables.paidDate")} hint={thaiDateHint(paidDate, locale)} error={errors.paid_date?.message} htmlFor="pv-date">
          <Controller
            control={control}
            name="paid_date"
            render={({ field }) => (
              <DateInput id="pv-date" value={field.value ?? ""} onChange={field.onChange} onBlur={field.onBlur} max={businessToday()} disabled={bank !== null} />
            )}
          />
        </Field>
        <Field label={t("payments.method")} htmlFor="pv-method">
          <Controller
            control={control}
            name="method"
            render={({ field }) => (
              <Select
                id="pv-method"
                value={field.value}
                onChange={field.onChange}
                disabled={bank !== null}
                options={PAYMENT_METHODS.map((m) => ({ value: m, label: t(METHOD_LABEL[m]) }))}
              />
            )}
          />
        </Field>
      </div>
      <Field label={t("payments.reference")} hint={t("payments.referenceHint")} error={errors.reference?.message} htmlFor="pv-ref">
        <input id="pv-ref" className={inputCls} maxLength={100} {...register("reference")} />
      </Field>

      <FormFiles label={t("files.slipField")} files={files} disabled={busy} slip />

      <section className="flex flex-col gap-2" aria-label={t("payables.billsToPay")}>
        <h3 className="wc-section-label">{t("payables.billsToPay")}</h3>
        {fields.map((f, i) => {
          const bill = bills[i];
          const lineErr = errors.lines?.[i];
          const hasWht = asMoney(watched[i]?.wht_amount) !== "0";
          return (
            <fieldset key={f.id} className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border)] p-3">
              <legend className="px-1 text-[12px] font-semibold">
                <span className="mono">{billRef(t, bill)}</span>
                {bill.supplier_invoice_no ? <span className="ml-2 font-normal text-[var(--muted)]">{t("payables.theirRef", { ref: bill.supplier_invoice_no })}</span> : null}
              </legend>
              <div className="flex flex-wrap justify-between gap-2 text-[12px] text-[var(--muted)]">
                <span>{t("payments.dueOn", { date: formatDocDate(bill.due_date, locale) })}</span>
                <span>
                  {t("payments.balanceLabel")} <MoneyDisplay value={bill.balance} className="font-semibold text-[var(--foreground)]" />
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label={t("payables.amountPaid")} error={lineErr?.amount?.message} htmlFor={`pv-amt-${i}`}>
                  <input id={`pv-amt-${i}`} inputMode="decimal" placeholder="0.00" className={inputCls} {...register(`lines.${i}.amount`)} />
                </Field>
                <Field label={t("payments.wht")} hint={t("payables.whtHint")} error={lineErr?.wht_amount?.message} htmlFor={`pv-wht-${i}`}>
                  <input id={`pv-wht-${i}`} inputMode="decimal" placeholder="0.00" className={inputCls} {...register(`lines.${i}.wht_amount`)} />
                </Field>
              </div>
              {hasWht || asMoney(watched[i]?.amount) !== "0" ? (
                <WhtHelper
                  doc={bill}
                  amount={asMoney(watched[i]?.amount)}
                  wht={asMoney(watched[i]?.wht_amount)}
                  onApply={(values) => {
                    setValue(`lines.${i}.amount`, values.amount, { shouldDirty: true });
                    setValue(`lines.${i}.wht_amount`, values.wht, { shouldDirty: true });
                    void trigger([`lines.${i}.amount`, `lines.${i}.wht_amount`]); // together: one alone may not fit the balance
                  }}
                />
              ) : null}
              {hasWht ? (
                <Field label={t("payments.whtCertificate")} error={lineErr?.wht_certificate_no?.message} htmlFor={`pv-cert-${i}`}>
                  <input id={`pv-cert-${i}`} className={inputCls} maxLength={50} {...register(`lines.${i}.wht_certificate_no`)} />
                </Field>
              ) : null}
            </fieldset>
          );
        })}
        {linesError ? <p className="text-[12px] text-[var(--danger)]">{t("payables.enterAnAmount")}</p> : null}
      </section>

      <Field label={t("payments.notes")} error={errors.notes?.message} htmlFor="pv-notes">
        <textarea id="pv-notes" className={`${inputCls} min-h-[64px] py-2`} {...register("notes")} />
      </Field>

      <section aria-label={t("payments.totalPreview")} className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface-sunken)] p-3 text-[13px]">
        <div className="flex items-baseline justify-between">
          <span>{t("payables.cashPaid")}</span>
          <MoneyDisplay value={cash} className="text-[15px] font-semibold" />
        </div>
        {wht !== "0.00" ? (
          <>
            <div className="flex items-baseline justify-between text-[var(--muted)]">
              <span>{t("payments.wht")}</span>
              <MoneyDisplay value={wht} />
            </div>
            <div className="flex items-baseline justify-between">
              <span>{t("payables.settled")}</span>
              <MoneyDisplay value={addMoney(cash, wht)} className="font-semibold" />
            </div>
          </>
        ) : null}
        <p className="mt-1 text-[12px] text-[var(--muted)]">{t("payables.issuedOnSave")}</p>
      </section>

      {apiErr ? <ActionError message={apiErr.userMessage} requestId={apiErr.requestId} /> : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>{t("orders.cancel")}</Button>
        <Button type="submit" variant="primary" disabled={busy || !isBankAmount(bank, cash)}>
          {busy ? t("masterData.saving") : t("payables.recordVoucher")}
        </Button>
      </div>
    </form>
  );
}

function FormBody({ preset, bank, onCancel, onSaved }: {
  preset: VoucherPreset | null;
  bank: BankVoucher | null;
  onCancel: () => void;
  onSaved: (voucher: VoucherDetail) => void;
}) {
  const t = useT();
  const [supplier, setSupplier] = React.useState<ComboboxItem | null>(
    preset ? { id: preset.supplierId, label: preset.supplierName ?? `#${preset.supplierId}` } : null,
  );
  const bills = useOpenBills(supplier?.id ?? null);

  return (
    <div className="flex flex-col gap-4">
      {preset ? (
        <p className="text-[13px]">
          <span className="text-[var(--muted)]">{t("payables.supplier")}: </span>
          <span className="font-medium">{supplier?.label}</span>
        </p>
      ) : (
        <SupplierPicker id="pv-supplier" value={supplier} onPick={setSupplier} />
      )}
      {supplier === null ? null : bills.isLoading ? (
        <LoadingState label={t("payables.loadingOpen")} />
      ) : bills.isError || !bills.data ? (
        <ErrorState error={bills.error} onRetry={() => void bills.refetch()} />
      ) : bills.data.items.length === 0 ? (
        <p className="text-[13px] text-[var(--muted)]">{t("payables.nothingOpen")}</p>
      ) : (
        <LinesForm
          key={supplier.id}
          supplierId={supplier.id}
          bills={bills.data.items}
          focusBillIds={bank?.billIds ?? (preset?.billId ? [preset.billId] : [])}
          bank={bank?.money ?? null}
          onCancel={onCancel}
          onSaved={onSaved}
        />
      )}
    </div>
  );
}

/** F4b: pay supplier bills (issues a payment voucher immediately). Mounted only while open. */
export function VoucherFormDrawer({ open, onOpenChange, preset, bank = null, onSaved }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  preset: VoucherPreset | null;
  bank?: BankVoucher | null;
  onSaved: (voucher: VoucherDetail) => void;
}) {
  const t = useT();
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent title={t("payables.newVoucherTitle")}>
        {open ? <FormBody preset={preset} bank={bank} onCancel={() => onOpenChange(false)} onSaved={onSaved} /> : null}
      </DrawerContent>
    </Drawer>
  );
}
