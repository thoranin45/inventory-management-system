"use client";

import * as React from "react";
import { Controller, useForm, useWatch, type UseFormReturn } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { BankMoneyNote, isBankAmount } from "@/components/bank/bank-money-note";
import { FormFiles, useFormFiles } from "@/components/documents/form-files";
import { Field, inputCls } from "@/components/invoices/doc-parts";
import { ActionError } from "@/components/orders/order-dialog-parts";
import { Button } from "@/components/ui/button";
import type { ComboboxItem } from "@/components/ui/combobox";
import { DateInput } from "@/components/ui/date-input";
import { DialogContent } from "@/components/ui/dialog";
import { Fold, FoldSection } from "@/components/ui/fold";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { isApiError } from "@/lib/api/errors";
import type { BankMoney } from "@/lib/api/schemas/bank";
import { addMoney, newClientRequestId, paymentFormInput, type PaymentForm as Values, type PaymentMethod } from "@/lib/api/schemas/payments";
import { businessToday, thaiDateHint } from "@/lib/business-date";
import { compareDecimals, sumDecimals } from "@/lib/decimal";
import { formatDocDate, formatMoney } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { cn } from "@/lib/utils";
import { METHOD_LABEL } from "./payment-parts";
import { WhtHelper, type WhtDocument } from "./wht-helper";

/**
 * Money that comes in for invoices (`receipt-form.tsx`) or goes out for a supplier's
 * bills (`payables/voucher-form.tsx`): the same short job either way, in the middle
 * of the screen. The two differ in their words, and in what is saved.
 */
export interface PaymentWords {
  title: MessageKey;
  /** the documents as a whole */
  documents: MessageKey;
  /** `{n}` of them are paid at once */
  several: MessageKey;
  amount: MessageKey;
  /** the same for one of several: `{number}` */
  amountOf: MessageKey;
  amountMissing: MessageKey;
  /** asked for before tax can be worked out */
  amountFirst: MessageKey;
  method: MessageKey;
  day: MessageKey;
  withheld: MessageKey;
  withheldHint: MessageKey;
  /** `{n}` more documents of the same party */
  others: MessageKey;
  cash: MessageKey;
  settled: MessageKey;
  onSave: MessageKey;
  save: MessageKey;
  pickParty: MessageKey;
  loading: MessageKey;
  nothingOpen: MessageKey;
}

/** An invoice, or a supplier's bill, with something left to pay. */
export interface OpenDocument extends WhtDocument {
  id: number;
  number: string;
  due_date?: string | null;
  /** what else it is known by */
  under?: string;
}

const MONEY_RE = /^\d{1,12}(\.\d{1,2})?$/;
const asMoney = (v: string | undefined) => (v && MONEY_RE.test(v.trim()) ? v.trim() : "0");
const isMoney = (v: string | undefined) => compareDecimals(asMoney(v), "0") > 0;
/** The everyday ones first. */
const METHODS: readonly PaymentMethod[] = ["TRANSFER", "CASH", "CHEQUE", "OTHER"];

type Place = { doc: OpenDocument; i: number };
type LineProps = { form: UseFormReturn<Values>; words: PaymentWords; id: string } & Place;

export function PaymentForm({ words, documents, focus, bank, start = {}, intro, slipKept, filesFor, record, save, onCancel }: {
  words: PaymentWords;
  documents: OpenDocument[];
  /** the ones being paid; the rest are folded away. None: all of them are offered */
  focus: number[];
  /** the bank transaction this money is: its day and amount are fixed */
  bank: BankMoney | null;
  /** what is known already; `amount` is for the first of `focus` */
  start?: { paid_on?: string; method?: PaymentMethod; reference?: string; amount?: string };
  /** said above the amounts */
  intro?: React.ReactNode;
  /** in the place of the files, where the slip is kept already */
  slipKept?: React.ReactNode;
  filesFor: "PAYMENT_RECEIPT" | "PAYMENT_VOUCHER";
  record: { isPending: boolean; isError: boolean; error: unknown };
  /** `attach` puts the chosen files with what was saved */
  save: (form: Values, clientRequestId: string, attach: (id: number) => Promise<void>) => void;
  onCancel: () => void;
}) {
  const { t, locale } = useI18n();
  const id = React.useId();
  // One key per opened form: a double click or a retry after a lost response returns the same document.
  const [requestId] = React.useState(newClientRequestId);
  const isFocus = (doc: OpenDocument) => focus.includes(doc.id);
  const first = documents.find(isFocus);
  const form = useForm<Values>({
    resolver: zodResolver(paymentFormInput),
    defaultValues: {
      paid_on: bank?.day ?? start.paid_on ?? businessToday(),
      method: start.method ?? "TRANSFER",
      reference: start.reference ?? "",
      notes: "",
      lines: documents.map((doc) => ({
        document_id: doc.id,
        balance: doc.balance,
        amount: !isFocus(doc) ? "" : ((doc === first && start.amount) || doc.balance),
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
  const paidOn = useWatch({ control, name: "paid_on" });
  const notes = useWatch({ control, name: "notes" });
  const cash = sumDecimals(watched.map((l) => asMoney(l?.amount)), 2);
  const wht = sumDecimals(watched.map((l) => asMoney(l?.wht_amount)), 2);
  const errors = formState.errors;
  const busy = record.isPending || files.isAttaching;
  const linesError = errors.lines?.message ?? errors.lines?.root?.message;

  const places: Place[] = documents.map((doc, i) => ({ doc, i }));
  const main = first ? places.filter(({ doc }) => isFocus(doc)) : places;
  const others = places.filter((place) => !main.includes(place));
  const paying = places.filter(({ i }) => isMoney(watched[i]?.amount) || isMoney(watched[i]?.wht_amount));
  const wrong = (field: "amount" | "wht_amount" | "wht_certificate_no", of = places) => of.some(({ i }) => errors.lines?.[i]?.[field] !== undefined);
  const withTotals = paying.length > 1 || main.length > 1 || wht !== "0.00";
  const line = { form, words, id };
  const apiErr = record.isError && isApiError(record.error) ? record.error : null;

  return (
    <form
      onSubmit={handleSubmit((values) => save(values, requestId, (saved) => files.attachTo(filesFor, saved)))}
      className="flex flex-col gap-4 pt-1"
      noValidate
      aria-label={t(words.title)}
    >
      {bank ? <BankMoneyNote bank={bank} cash={cash} /> : null}
      {intro}

      <section className="flex flex-col gap-2" aria-label={t(words.documents)}>
        {main.length === 1 ? <BigAmount {...line} {...main[0]} /> : <AmountRows {...line} places={main} />}
        {linesError ? <p className="text-[12px] text-[var(--danger)]">{t(words.amountMissing)}</p> : null}
      </section>

      <Controller
        control={control}
        name="method"
        render={({ field }) => <MethodButtons label={t(words.method)} value={field.value} onChange={field.onChange} disabled={bank !== null} />}
      />
      <div className="grid grid-cols-1 items-start gap-x-3 gap-y-4 min-[480px]:grid-cols-2">
        <Field label={t(words.day)} hint={thaiDateHint(paidOn, locale)} error={errors.paid_on?.message} htmlFor={`${id}-day`}>
          <Controller
            control={control}
            name="paid_on"
            render={({ field }) => (
              <DateInput id={`${id}-day`} className="[&_.wc-field]:h-11" value={field.value ?? ""} onChange={field.onChange} onBlur={field.onBlur} max={businessToday()} disabled={bank !== null} />
            )}
          />
        </Field>
        <Field label={t("payments.reference")} hint={t("payments.referenceHint")} error={errors.reference?.message} htmlFor={`${id}-ref`}>
          <input id={`${id}-ref`} className={inputCls} maxLength={100} {...register("reference")} />
        </Field>
      </div>
      {slipKept ?? <FormFiles label={t("files.slipField")} files={files} disabled={busy} slip />}

      {/* the buttons and the totals lie over the foot of the box */}
      <div className={withTotals ? "[--below:9.5rem]" : "[--below:4.5rem]"}>
        <FoldSection label={t(words.withheld)} value={wht === "0.00" ? null : formatMoney(wht)} forced={wrong("wht_amount") || wrong("wht_certificate_no")}>
          {paying.length === 0 ? <p className="text-[12px] text-[var(--muted)]">{t(words.amountFirst)}</p> : null}
          <div className="flex flex-col gap-4">
            {paying.map((place) => (
              <Withheld key={place.doc.id} {...line} {...place} named={paying.length > 1} />
            ))}
          </div>
        </FoldSection>
        {others.length > 0 ? (
          <FoldSection label={t(words.others, { n: others.length })} forced={wrong("amount", others)}>
            <AmountRows {...line} places={others} />
          </FoldSection>
        ) : null}
        <FoldSection label={t("payments.notes")} value={notes} forced={errors.notes !== undefined}>
          <Field label={t("payments.notes")} error={errors.notes?.message} htmlFor={`${id}-notes`}>
            <textarea id={`${id}-notes`} className={`${inputCls} min-h-[64px] py-2`} {...register("notes")} />
          </Field>
        </FoldSection>
      </div>

      {apiErr ? <ActionError message={apiErr.userMessage} requestId={apiErr.requestId} /> : null}
      <div className="sticky -bottom-5 -mb-5 -ml-5 -mr-4 flex flex-col gap-3 border-t border-[var(--border)] bg-[var(--surface-raised)] pb-5 pl-5 pr-4 pt-3">
        <Totals words={words} cash={cash} wht={wht} shown={withTotals} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <p className="flex-[1_1_200px] text-[12px] text-[var(--muted)]">{t(words.onSave)}</p>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onCancel}>{t("orders.cancel")}</Button>
            <Button type="submit" variant="primary" disabled={busy || !isBankAmount(bank, cash)}>
              {busy ? t("masterData.saving") : t(words.save)}
            </Button>
          </div>
        </div>
      </div>
    </form>
  );
}

/** One document is paid: its amount is what the box is about. */
function BigAmount({ form, words, id: formId, doc, i }: LineProps) {
  const { t, locale } = useI18n();
  const id = `${formId}-amt-${i}`;
  return (
    <Field label={t(words.amount)} error={form.formState.errors.lines?.[i]?.amount?.message} htmlFor={id}>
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
        <span>{[t("payments.dueOn", { date: formatDocDate(doc.due_date, locale) }), doc.under].filter(Boolean).join(" · ")}</span>
        <span>
          {t("payments.balanceLabel")} <MoneyDisplay value={doc.balance} className="font-semibold text-[var(--foreground)]" />
        </span>
      </p>
    </Field>
  );
}

/** Several of them, one line each. */
function AmountRows({ form, words, id, places }: Pick<LineProps, "form" | "words" | "id"> & { places: Place[] }) {
  const { t, locale } = useI18n();
  return (
    <ul className="divide-y divide-[var(--border)] rounded-[var(--r-md)] border border-[var(--border)]">
      {places.map(({ doc, i }) => (
        <li key={doc.id} className="grid grid-cols-[minmax(0,1fr)_minmax(110px,150px)] items-start gap-3 px-3 py-2">
          <div className="min-w-0 pt-1">
            <p className="mono text-[13px] font-medium">{doc.number}</p>
            <p className="text-[12px] text-[var(--muted)]">
              {t("payments.balanceLabel")} <MoneyDisplay value={doc.balance} /> · {t("payments.dueOn", { date: formatDocDate(doc.due_date, locale) })}
              {doc.under ? ` · ${doc.under}` : null}
            </p>
          </div>
          <Field label={t(words.amountOf, { number: doc.number })} labelHidden error={form.formState.errors.lines?.[i]?.amount?.message} htmlFor={`${id}-amt-${i}`}>
            <input
              id={`${id}-amt-${i}`}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              className={cn(inputCls, "tnum text-right")}
              {...form.register(`lines.${i}.amount`)}
            />
          </Field>
        </li>
      ))}
    </ul>
  );
}

function MethodButtons({ label, value, onChange, disabled }: { label: string; value: PaymentMethod; onChange: (method: PaymentMethod) => void; disabled: boolean }) {
  const t = useT();
  const name = React.useId();
  return (
    <fieldset disabled={disabled} className="disabled:opacity-60">
      <legend className="pb-1 text-[12px] font-semibold text-[var(--muted)]">{label}</legend>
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

/** The tax kept back from one of them. */
function Withheld({ form, words, id, doc, i, named }: LineProps & { named: boolean }) {
  const t = useT();
  const { register, setValue, trigger, formState } = form;
  const line = useWatch({ control: form.control, name: `lines.${i}` });
  const errors = formState.errors.lines?.[i];
  return (
    <div className="flex flex-col gap-3">
      {named ? <p className="mono text-[13px] font-medium">{doc.number}</p> : null}
      <WhtHelper
        doc={doc}
        amount={asMoney(line?.amount)}
        wht={asMoney(line?.wht_amount)}
        onApply={(values) => {
          setValue(`lines.${i}.amount`, values.amount, { shouldDirty: true });
          setValue(`lines.${i}.wht_amount`, values.wht, { shouldDirty: true });
          void trigger([`lines.${i}.amount`, `lines.${i}.wht_amount`]); // together: one alone may not fit the balance
        }}
      />
      <div className="grid grid-cols-1 items-start gap-3 min-[480px]:grid-cols-2">
        <Field label={t("payments.wht")} hint={t(words.withheldHint)} error={errors?.wht_amount?.message} htmlFor={`${id}-wht-${i}`}>
          <input id={`${id}-wht-${i}`} inputMode="decimal" autoComplete="off" placeholder="0.00" className={cn(inputCls, "tnum text-right")} {...register(`lines.${i}.wht_amount`)} />
        </Field>
        <Field label={t("payments.whtCertificate")} error={errors?.wht_certificate_no?.message} htmlFor={`${id}-cert-${i}`}>
          <input id={`${id}-cert-${i}`} className={inputCls} maxLength={50} {...register(`lines.${i}.wht_certificate_no`)} />
        </Field>
      </div>
    </div>
  );
}

/** Not there while it would only repeat the one amount. */
function Totals({ words, cash, wht, shown }: { words: PaymentWords; cash: string; wht: string; shown: boolean }) {
  const t = useT();
  return (
    <Fold open={shown}>
      <section aria-label={t("payments.totalPreview")} className="flex flex-col gap-1 text-[13px]">
        <div className="flex items-baseline justify-between">
          <span>{t(words.cash)}</span>
          <MoneyDisplay value={cash} className="text-[15px] font-semibold" />
        </div>
        {wht !== "0.00" ? (
          <>
            <div className="flex items-baseline justify-between text-[var(--muted)]">
              <span>{t("payments.wht")}</span>
              <MoneyDisplay value={wht} />
            </div>
            <div className="flex items-baseline justify-between">
              <span>{t(words.settled)}</span>
              <MoneyDisplay value={addMoney(cash, wht)} className="font-semibold" />
            </div>
          </>
        ) : null}
      </section>
    </Fold>
  );
}

/** The box around the form: who it is about, and their unpaid documents once they are here. */
export function PaymentBox<D extends OpenDocument>({ words, party, picker, asked, fromBank, open, children }: {
  words: PaymentWords;
  party: ComboboxItem | null;
  /** chooses who; left out where that is known */
  picker?: React.ReactNode;
  /** the documents that this was opened for */
  asked: number[];
  /** the amount is given, so none is filled in that was not asked for */
  fromBank: boolean;
  /** what `party` has to pay */
  open: { documents: D[] | undefined; isError: boolean; error: unknown; refetch: () => unknown };
  children: (of: { partyId: number; documents: D[]; focus: number[] }) => React.ReactNode;
}) {
  const t = useT();
  // The documents as they were when the form opened: its lines stand for them, one for one,
  // and what has just been paid is not taken away under it.
  const [loaded, setLoaded] = React.useState<{ party: number; documents: D[]; focus: number[] } | null>(null);
  if (party && open.documents && loaded?.party !== party.id) {
    const items = open.documents;
    // somebody with one unpaid document pays that one
    const focus = asked.length === 0 && !fromBank && items.length === 1 ? [items[0].id] : asked;
    // the ones this was opened for come first, however many older ones there are
    const documents = [...items].sort((a, b) => Number(focus.includes(b.id)) - Number(focus.includes(a.id)));
    setLoaded({ party: party.id, documents, focus });
  }
  const ready = party !== null && loaded?.party === party.id;
  const paid = ready ? loaded.documents.filter((doc) => loaded.focus.includes(doc.id)) : [];
  const which = paid.length === 1 ? paid[0].number : paid.length > 1 ? t(words.several, { n: paid.length }) : null;
  const withForm = ready && loaded.documents.length > 0;
  const nothing = ready && !withForm;

  return (
    <DialogContent
      title={t(words.title)}
      description={picker ? undefined : [which, party?.label].filter(Boolean).join(" · ")}
      // a scrollbar has its place from the start, so nothing moves aside when a part unfolds
      className="w-[min(560px,94vw)] pr-4 [scrollbar-gutter:stable] [scrollbar-width:thin]"
    >
      {picker}
      <div className="-mb-5 -ml-5 -mr-4">
        <Fold open={!withForm} className="wc-fold-tall">
          {/* about as high as the form that comes, or as the list to choose from */}
          <div className={cn("pb-5 pl-5 pr-4", picker ? "min-h-[19rem]" : !nothing && !open.isError && "min-h-[40rem]")}>
            {party === null ? (
              <p className="text-[13px] text-[var(--muted)]">{t(words.pickParty)}</p>
            ) : nothing ? (
              <p className="text-[13px] text-[var(--muted)]">{t(words.nothingOpen)}</p>
            ) : open.isError ? (
              <ErrorState error={open.error} onRetry={() => void open.refetch()} />
            ) : (
              <LoadingState label={t(words.loading)} />
            )}
          </div>
        </Fold>
        <Fold open={withForm} className="wc-fold-tall">
          <div className="pb-5 pl-5 pr-4">
            {withForm ? <React.Fragment key={party.id}>{children({ ...loaded, partyId: party.id })}</React.Fragment> : null}
          </div>
        </Fold>
      </div>
    </DialogContent>
  );
}
