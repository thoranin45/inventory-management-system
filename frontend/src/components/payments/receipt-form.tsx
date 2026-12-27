"use client";

import * as React from "react";
import { Controller, useForm, useWatch, type UseFormReturn } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";

import { BankMoneyNote, isBankAmount } from "@/components/bank/bank-money-note";
import { FormFiles, useFormFiles } from "@/components/documents/form-files";
import { errorText, Field, inputCls } from "@/components/invoices/doc-parts";
import { ActionError } from "@/components/orders/order-dialog-parts";
import { Button } from "@/components/ui/button";
import type { ComboboxItem } from "@/components/ui/combobox";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Fold, FoldSection } from "@/components/ui/fold";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { isApiError } from "@/lib/api/errors";
import type { BankMoney } from "@/lib/api/schemas/bank";
import type { InvoiceRow } from "@/lib/api/schemas/invoices";
import {
  addMoney,
  newClientRequestId,
  PAYMENT_METHODS,
  receiptFormInput,
  toReceiptPayload,
  type PaymentMethod,
  type ReceiptDetail,
  type ReceiptForm,
} from "@/lib/api/schemas/payments";
import { businessToday, thaiDateHint } from "@/lib/business-date";
import { compareDecimals, sumDecimals } from "@/lib/decimal";
import { formatDocDate, formatMoney } from "@/lib/format";
import { useLinger } from "@/lib/hooks/use-linger";
import { useI18n, useT } from "@/lib/i18n/client";
import { useRecordPayment } from "@/lib/query/payments";
import { cn } from "@/lib/utils";
import { CustomerPicker, METHOD_LABEL, useOpenInvoices } from "./payment-parts";
import { WhtHelper } from "./wht-helper";

/** Who pays, and which of their invoices (none: they are chosen in the box). */
export type PaymentPreset = { customerId: number; customerName: string | null; invoiceIds: number[] };
/** Opened from a bank transaction: its day and amount are fixed, and saving matches the two. */
export type BankReceipt = { money: BankMoney; invoiceIds: number[] };
/** The customer told the shop of this money with a slip; it is kept with the receipt, so it is not attached here. */
export type NoticedPayment = { id: number; reference: string | null };

const MONEY_RE = /^\d{1,12}(\.\d{1,2})?$/;
const asMoney = (v: string | undefined) => (v && MONEY_RE.test(v.trim()) ? v.trim() : "0");
const isMoney = (v: string | undefined) => compareDecimals(asMoney(v), "0") > 0;
/** The everyday ones first. */
const METHODS: readonly PaymentMethod[] = ["TRANSFER", "CASH", "CHEQUE", "OTHER"];

type FormProps = {
  customerId: number;
  invoices: InvoiceRow[];
  /** the ones being paid; the rest are folded away */
  focusInvoiceIds: number[];
  bank: BankMoney | null;
  notice: NoticedPayment | null;
  onCancel: () => void;
  onSaved: (receipt: ReceiptDetail) => void;
  onOpenReceipt?: (id: number) => void;
};

function PaymentForm({ customerId, invoices, focusInvoiceIds, bank, notice, onCancel, onSaved, onOpenReceipt }: FormProps) {
  const { t, locale } = useI18n();
  const record = useRecordPayment();
  // One key per opened form: a double click or a retry after a lost response returns the same receipt.
  const [requestId] = React.useState(newClientRequestId);
  const isFocus = (inv: InvoiceRow) => focusInvoiceIds.includes(inv.id);
  // The order was marked as paid before it had an invoice: start from what the mark says.
  const focused = bank ? undefined : invoices.find(isFocus);
  const told = focused?.order_paid && Number(focused.paid_total ?? 0) === 0 ? focused.order_paid : null;
  const form = useForm<ReceiptForm>({
    resolver: zodResolver(receiptFormInput),
    defaultValues: {
      customer_id: customerId,
      received_date: bank?.day ?? told?.paid_on ?? businessToday(),
      method: PAYMENT_METHODS.find((m) => m === told?.method) ?? "TRANSFER",
      reference: notice?.reference ?? "",
      notes: "",
      lines: invoices.map((inv) => ({
        invoice_id: inv.id,
        balance: inv.balance,
        amount: !isFocus(inv) ? "" : inv === focused && told && compareDecimals(told.amount, inv.balance) < 0 ? told.amount : inv.balance,
        wht_amount: "",
        wht_certificate_no: "",
      })),
    },
  });
  const { control, register, handleSubmit, formState, getValues, setValue } = form;
  const files = useFormFiles((reference) => {
    if (!getValues("reference")?.trim()) setValue("reference", reference, { shouldValidate: true });
  });
  const watched = useWatch({ control, name: "lines" }) ?? [];
  const receivedDate = useWatch({ control, name: "received_date" });
  const notes = useWatch({ control, name: "notes" });
  const cash = sumDecimals(watched.map((l) => asMoney(l?.amount)), 2);
  const wht = sumDecimals(watched.map((l) => asMoney(l?.wht_amount)), 2);
  const errors = formState.errors;
  const busy = record.isPending || files.isAttaching;
  const linesError = errors.lines?.message ?? errors.lines?.root?.message;

  const places = invoices.map((inv, i) => ({ inv, i }));
  const main = focused || bank ? places.filter(({ inv }) => isFocus(inv)) : places;
  const others = places.filter((place) => !main.includes(place));
  const paying = places.filter(({ i }) => isMoney(watched[i]?.amount) || isMoney(watched[i]?.wht_amount));
  const wrong = (field: "amount" | "wht_amount" | "wht_certificate_no", of = places) => of.some(({ i }) => errors.lines?.[i]?.[field] !== undefined);

  const onSubmit = (values: ReceiptForm) =>
    record.mutate({ ...toReceiptPayload(values, requestId), ...(bank ? { bank_transaction_id: bank.transactionId } : {}), ...(notice ? { payment_notice_id: notice.id } : {}) }, {
      onSuccess: async (data) => {
        toast.success(
          t("payments.recordedToast", { number: data.receipt_number }),
          onOpenReceipt ? { action: { label: t("docPage.openReceipt"), onClick: () => onOpenReceipt(data.id) } } : undefined,
        );
        await files.attachTo("PAYMENT_RECEIPT", data.id);
        onSaved(data);
      },
      onError: (error) => toast.error(t("payments.recordFailed"), { description: errorText(error, t("sales.somethingWrong")).message }),
    });
  const apiErr = record.isError && isApiError(record.error) ? record.error : null;

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-4 pt-1" noValidate aria-label={t("payments.newTitle")}>
      {bank ? <BankMoneyNote bank={bank} cash={cash} /> : null}
      {told ? (
        <p className="rounded-[var(--r-md)] bg-[var(--accent-subtle)] px-3 py-2 text-[13px]">
          {t("payments.orderPaid", {
            order: focused?.sales_order_number ?? "",
            amount: formatMoney(told.amount),
            date: formatDocDate(told.paid_on, locale),
          })}
        </p>
      ) : null}

      <section className="flex flex-col gap-2" aria-label={t("payments.invoicesToPay")}>
        {main.length === 1 ? <BigAmount form={form} {...main[0]} /> : <AmountRows form={form} places={main} />}
        {linesError ? <p className="text-[12px] text-[var(--danger)]">{t("payments.enterAnAmount")}</p> : null}
      </section>

      <Controller
        control={control}
        name="method"
        render={({ field }) => <MethodButtons value={field.value} onChange={field.onChange} disabled={bank !== null} />}
      />
      <div className="grid grid-cols-1 items-start gap-x-3 gap-y-4 min-[480px]:grid-cols-2">
        <Field label={t("payments.receivedDate")} hint={thaiDateHint(receivedDate, locale)} error={errors.received_date?.message} htmlFor="rc-date">
          <Controller
            control={control}
            name="received_date"
            render={({ field }) => (
              <DateInput id="rc-date" value={field.value ?? ""} onChange={field.onChange} onBlur={field.onBlur} max={businessToday()} disabled={bank !== null} />
            )}
          />
        </Field>
        <Field label={t("payments.reference")} hint={t("payments.referenceHint")} error={errors.reference?.message} htmlFor="rc-ref">
          <input id="rc-ref" className={inputCls} maxLength={100} {...register("reference")} />
        </Field>
      </div>
      {notice ? (
        <p className="text-[12px] text-[var(--muted)]">{t("paymentNotices.slipKept")}</p>
      ) : (
        <FormFiles label={t("files.slipField")} files={files} disabled={busy} slip />
      )}

      <div>
        <FoldSection
          label={t("payments.whtSection")}
          value={wht === "0.00" ? null : formatMoney(wht)}
          forced={wrong("wht_amount") || wrong("wht_certificate_no")}
        >
          {paying.length === 0 ? <p className="text-[12px] text-[var(--muted)]">{t("payments.amountFirst")}</p> : null}
          <div className="flex flex-col gap-4">
            {paying.map((place) => (
              <Withheld key={place.inv.id} form={form} {...place} named={paying.length > 1} />
            ))}
          </div>
        </FoldSection>
        {others.length > 0 ? (
          <FoldSection label={t("payments.otherInvoices", { n: others.length })} forced={wrong("amount", others)}>
            <AmountRows form={form} places={others} />
          </FoldSection>
        ) : null}
        <FoldSection label={t("payments.notes")} value={notes} forced={errors.notes !== undefined}>
          <Field label={t("payments.notes")} error={errors.notes?.message} htmlFor="rc-notes">
            <textarea id="rc-notes" className={`${inputCls} min-h-[64px] py-2`} {...register("notes")} />
          </Field>
        </FoldSection>
      </div>

      {apiErr ? <ActionError message={apiErr.userMessage} requestId={apiErr.requestId} /> : null}
      <div className="sticky -bottom-5 -mb-5 -ml-5 -mr-4 flex flex-col gap-3 border-t border-[var(--border)] bg-[var(--surface-raised)] pb-5 pl-5 pr-4 pt-3">
        <Totals cash={cash} wht={wht} shown={paying.length > 1 || main.length > 1 || wht !== "0.00"} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <p className="flex-[1_1_200px] text-[12px] text-[var(--muted)]">{t("payments.issuedOnSave")}</p>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onCancel}>{t("orders.cancel")}</Button>
            <Button type="submit" variant="primary" disabled={busy || !isBankAmount(bank, cash)}>
              {busy ? t("masterData.saving") : t("payments.record")}
            </Button>
          </div>
        </div>
      </div>
    </form>
  );
}

type LineProps = { form: UseFormReturn<ReceiptForm>; inv: InvoiceRow; i: number };

/** One invoice is paid: its amount is what the box is about. */
function BigAmount({ form, inv, i }: LineProps) {
  const { t, locale } = useI18n();
  const id = `rc-amt-${i}`;
  return (
    <Field label={t("payments.amount")} error={form.formState.errors.lines?.[i]?.amount?.message} htmlFor={id}>
      <div className="wc-field flex h-14 items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-4">
        <span aria-hidden className="text-[20px] text-[var(--muted)]">฿</span>
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          className="wc-bare-input tnum h-full w-full min-w-0 bg-transparent text-right text-[26px] font-semibold outline-none"
          {...form.register(`lines.${i}.amount`)}
        />
      </div>
      <p className="flex flex-wrap justify-between gap-x-3 pt-[2px] text-[12px] text-[var(--muted)]">
        <span>{t("payments.dueOn", { date: formatDocDate(inv.due_date, locale) })}</span>
        <span>
          {t("payments.balanceLabel")} <MoneyDisplay value={inv.balance} className="font-semibold text-[var(--foreground)]" />
        </span>
      </p>
    </Field>
  );
}

/** Several invoices, one line each. */
function AmountRows({ form, places }: { form: LineProps["form"]; places: { inv: InvoiceRow; i: number }[] }) {
  const { t, locale } = useI18n();
  return (
    <ul className="divide-y divide-[var(--border)] rounded-[var(--r-md)] border border-[var(--border)]">
      {places.map(({ inv, i }) => {
        const number = inv.invoice_number ?? `#${inv.id}`;
        return (
          <li key={inv.id} className="grid grid-cols-[minmax(0,1fr)_minmax(110px,150px)] items-start gap-3 px-3 py-2">
            <div className="min-w-0 pt-1">
              <p className="mono text-[13px] font-medium">{number}</p>
              <p className="text-[12px] text-[var(--muted)]">
                {t("payments.balanceLabel")} <MoneyDisplay value={inv.balance} /> · {t("payments.dueOn", { date: formatDocDate(inv.due_date, locale) })}
              </p>
            </div>
            <Field label={t("payments.amountOf", { number })} labelHidden error={form.formState.errors.lines?.[i]?.amount?.message} htmlFor={`rc-amt-${i}`}>
              <input
                id={`rc-amt-${i}`}
                inputMode="decimal"
                autoComplete="off"
                placeholder="0.00"
                className={cn(inputCls, "tnum text-right")}
                {...form.register(`lines.${i}.amount`)}
              />
            </Field>
          </li>
        );
      })}
    </ul>
  );
}

function MethodButtons({ value, onChange, disabled }: { value: PaymentMethod; onChange: (method: PaymentMethod) => void; disabled: boolean }) {
  const t = useT();
  const name = React.useId();
  return (
    <fieldset disabled={disabled} className="disabled:opacity-60">
      <legend className="pb-1 text-[12px] font-semibold text-[var(--muted)]">{t("payments.howPaid")}</legend>
      <div className="grid grid-cols-2 gap-2 min-[480px]:grid-cols-4">
        {METHODS.map((method) => (
          <label
            key={method}
            className={cn(
              "flex min-h-11 cursor-pointer items-center justify-center rounded-[var(--r-md)] border px-2 text-center text-[13px] font-medium transition-colors duration-150 has-focus-visible:outline-2 has-focus-visible:outline-[var(--focus)]",
              value === method
                ? "border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--accent)]"
                : "border-[var(--border-strong)] bg-[var(--surface)] hover:bg-[var(--surface-sunken)]",
            )}
          >
            <input type="radio" name={name} checked={value === method} onChange={() => onChange(method)} className="sr-only" />
            {t(METHOD_LABEL[method])}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The tax a customer kept back from one invoice. */
function Withheld({ form, inv, i, named }: LineProps & { named: boolean }) {
  const t = useT();
  const { register, setValue, trigger, formState } = form;
  const line = useWatch({ control: form.control, name: `lines.${i}` });
  const errors = formState.errors.lines?.[i];
  return (
    <div className="flex flex-col gap-3">
      {named ? <p className="mono text-[13px] font-medium">{inv.invoice_number ?? `#${inv.id}`}</p> : null}
      <WhtHelper
        doc={inv}
        amount={asMoney(line?.amount)}
        wht={asMoney(line?.wht_amount)}
        onApply={(values) => {
          setValue(`lines.${i}.amount`, values.amount, { shouldDirty: true });
          setValue(`lines.${i}.wht_amount`, values.wht, { shouldDirty: true });
          void trigger([`lines.${i}.amount`, `lines.${i}.wht_amount`]); // together: one alone may not fit the balance
        }}
      />
      <div className="grid grid-cols-1 items-start gap-3 min-[480px]:grid-cols-2">
        <Field label={t("payments.wht")} hint={t("payments.whtHint")} error={errors?.wht_amount?.message} htmlFor={`rc-wht-${i}`}>
          <input id={`rc-wht-${i}`} inputMode="decimal" autoComplete="off" placeholder="0.00" className={cn(inputCls, "tnum text-right")} {...register(`lines.${i}.wht_amount`)} />
        </Field>
        <Field label={t("payments.whtCertificate")} error={errors?.wht_certificate_no?.message} htmlFor={`rc-cert-${i}`}>
          <input id={`rc-cert-${i}`} className={inputCls} maxLength={50} {...register(`lines.${i}.wht_certificate_no`)} />
        </Field>
      </div>
    </div>
  );
}

/** Not there while it would only repeat the one amount. */
function Totals({ cash, wht, shown }: { cash: string; wht: string; shown: boolean }) {
  const t = useT();
  return (
    <Fold open={shown}>
      <section aria-label={t("payments.totalPreview")} className="flex flex-col gap-1 text-[13px]">
        <div className="flex items-baseline justify-between">
          <span>{t("payments.cashReceived")}</span>
          <MoneyDisplay value={cash} className="text-[15px] font-semibold" />
        </div>
        {wht !== "0.00" ? (
          <>
            <div className="flex items-baseline justify-between text-[var(--muted)]">
              <span>{t("payments.wht")}</span>
              <MoneyDisplay value={wht} />
            </div>
            <div className="flex items-baseline justify-between">
              <span>{t("payments.settled")}</span>
              <MoneyDisplay value={addMoney(cash, wht)} className="font-semibold" />
            </div>
          </>
        ) : null}
      </section>
    </Fold>
  );
}

type BoxProps = {
  preset: PaymentPreset | null;
  bank: BankReceipt | null;
} & Pick<FormProps, "notice" | "onCancel" | "onSaved" | "onOpenReceipt">;

function PaymentBox({ preset: givenPreset, bank: givenBank, ...rest }: BoxProps) {
  const t = useT();
  // as it was opened, also while it fades out after what opened it has moved on
  const [{ preset, bank }] = React.useState({ preset: givenPreset, bank: givenBank });
  const [customer, setCustomer] = React.useState<ComboboxItem | null>(
    preset ? { id: preset.customerId, label: preset.customerName ?? `#${preset.customerId}` } : null,
  );
  const open = useOpenInvoices(customer?.id ?? null);
  // The invoices as they were when the form opened: its lines stand for them, one for one,
  // and what has just been paid is not taken away under it.
  const [loaded, setLoaded] = React.useState<{ customerId: number; invoices: InvoiceRow[]; focus: number[] } | null>(null);
  if (customer && open.data && loaded?.customerId !== customer.id) {
    const items = open.data.items;
    const asked = bank?.invoiceIds ?? preset?.invoiceIds ?? [];
    // a customer with one unpaid invoice pays that one
    const focus = asked.length === 0 && !bank && items.length === 1 ? [items[0].id] : asked;
    // the ones this was opened for come first, however many older ones there are
    const invoices = [...items].sort((a, b) => Number(focus.includes(b.id)) - Number(focus.includes(a.id)));
    setLoaded({ customerId: customer.id, invoices, focus });
  }
  const ready = customer !== null && loaded?.customerId === customer.id;
  const paid = ready ? loaded.invoices.filter((inv) => loaded.focus.includes(inv.id)) : [];
  const which = paid.length === 1 ? (paid[0].invoice_number ?? `#${paid[0].id}`) : paid.length > 1 ? t("payments.severalInvoices", { n: paid.length }) : null;
  const about = preset ? [which, customer?.label].filter(Boolean).join(" · ") : undefined;
  const withForm = ready && loaded.invoices.length > 0;
  const nothing = ready && !withForm;

  return (
    <DialogContent
      title={t("payments.newTitle")}
      description={about}
      // a scrollbar has its place from the start, so nothing moves aside when a part unfolds
      className="w-[min(560px,94vw)] pr-4 [scrollbar-gutter:stable] [scrollbar-width:thin]"
    >
      {preset ? null : <CustomerPicker id="rc-customer" value={customer} onPick={setCustomer} />}
      <div className="-mb-5 -ml-5 -mr-4">
        <Fold open={!withForm} className="wc-fold-tall">
          {/* about as high as the form that comes, or as the list of customers */}
          <div className={cn("pb-5 pl-5 pr-4", !preset ? "min-h-[19rem]" : !nothing && !open.isError && "min-h-[40rem]")}>
            {customer === null ? (
              <p className="text-[13px] text-[var(--muted)]">{t("payments.pickCustomer")}</p>
            ) : nothing ? (
              <p className="text-[13px] text-[var(--muted)]">{t("payments.nothingOpen")}</p>
            ) : open.isError ? (
              <ErrorState error={open.error} onRetry={() => void open.refetch()} />
            ) : (
              <LoadingState label={t("payments.loadingOpen")} />
            )}
          </div>
        </Fold>
        <Fold open={withForm} className="wc-fold-tall">
          <div className="pb-5 pl-5 pr-4">
            {withForm ? (
              <PaymentForm
                key={customer.id}
                customerId={customer.id}
                invoices={loaded.invoices}
                focusInvoiceIds={loaded.focus}
                bank={bank?.money ?? null}
                {...rest}
              />
            ) : null}
          </div>
        </Fold>
      </div>
    </DialogContent>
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
      {shown ? <PaymentBox key={shown} preset={preset} bank={bank} notice={notice} onCancel={() => onOpenChange(false)} onSaved={onSaved} onOpenReceipt={onOpenReceipt} /> : null}
    </Dialog>
  );
}
