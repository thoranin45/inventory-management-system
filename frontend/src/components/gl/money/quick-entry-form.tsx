"use client";

import * as React from "react";
import Link from "next/link";
import { X } from "lucide-react";
import { toast } from "sonner";

import { passwordFieldClass } from "@/components/account/change-password-form";
import { FileDrop, fileProblem } from "@/components/documents/attachments";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { FilterStrip } from "@/components/ui/filter-strip";
import { Panel } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { BankMoneyNote } from "@/components/bank/bank-money-note";
import type { BankMoney } from "@/lib/api/schemas/bank";
import type { GlAccount, QuickEntry } from "@/lib/api/schemas/gl";
import { newClientRequestId } from "@/lib/api/schemas/payments";
import { businessToday } from "@/lib/business-date";
import { formatDocDate, formatFileSize, formatMoney } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useAttachFiles } from "@/lib/query/attachments";
import { usePostManualEntry } from "@/lib/query/gl";
import { cn } from "@/lib/utils";
import { parseAmount } from "../entry-lines-model";
import { accountName, errorOf, Field, FormAlert, type FormError } from "../parts";
import { entriesOf, linesFor, MONEY_TABS, moneyAccounts, type MoneyTab } from "./quick-entry-model";

const LINK = "font-medium underline";

/** Which cash or bank account: all of them in view, because there are only a few. */
function AccountChoice({
  name,
  legend,
  accounts,
  value,
  onChange,
  error,
}: {
  name: string;
  legend: string;
  accounts: GlAccount[];
  value: number | null;
  onChange: (id: number) => void;
  error: string;
}) {
  const { locale } = useI18n();
  return (
    <fieldset aria-describedby={error ? `${name}-error` : undefined}>
      <legend className="mb-[5px] text-[12px] font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {accounts.map((account) => (
          <label
            key={account.id}
            className={cn(
              "flex min-h-10 cursor-pointer items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[13px] max-[1023.98px]:min-h-11",
              value === account.id && "border-[var(--accent)] bg-[var(--accent-subtle)] font-medium",
            )}
          >
            <input type="radio" name={name} checked={value === account.id} onChange={() => onChange(account.id)} />
            {accountName(account, locale)}
          </label>
        ))}
      </div>
      {error ? (
        <p id={`${name}-error`} className="mt-1 text-[11.5px] text-[var(--danger)]">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

/** Rows of documents that already record this money, so it is not entered twice. */
function UseDocuments({ tab }: { tab: MoneyTab }) {
  const { t } = useI18n();
  if (tab === "MOVE") return null;
  return (
    <div className="rounded-[var(--r-md)] bg-[var(--surface-sunken)] px-3 py-2 text-[12.5px] text-[var(--muted)]">
      <p>{t(tab === "PAY" ? "money.notHerePay" : "money.notHereReceive")}</p>
      <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[var(--foreground)]">
        {tab === "PAY" ? (
          <>
            <Link href="/supplier-bills" className={LINK}>
              {t("nav.supplierBills")}
            </Link>
            <Link href="/payment-vouchers" className={LINK}>
              {t("nav.paymentVouchers")}
            </Link>
          </>
        ) : (
          <Link href="/payment-receipts" className={LINK}>
            {t("nav.receipts")}
          </Link>
        )}
      </p>
    </div>
  );
}

/** The bank transaction the entry is for, and the ledger account of that bank account if it has one. */
export type BankEntry = { money: BankMoney; direction: "IN" | "OUT"; accountId: number | null };

/**
 * Money in and out without debit and credit: what for, how much, from or into
 * which account. The entry it makes is an ordinary manual entry.
 *
 * Opened from a bank transaction, its day, amount and bank account are given,
 * and saving matches the two.
 */
export function QuickEntryForm({ chart, entries, bank, onSaved }: {
  chart: GlAccount[];
  entries: QuickEntry[];
  bank?: BankEntry;
  onSaved?: () => void;
}) {
  const { t, locale } = useI18n();
  const post = usePostManualEntry();
  const attach = useAttachFiles();
  const accounts = moneyAccounts(chart);
  const tabs = MONEY_TABS.filter((value) => !bank || value === "MOVE" || value === (bank.direction === "IN" ? "RECEIVE" : "PAY"));
  const [tab, setTab] = React.useState<MoneyTab>(tabs[0]);
  const [entryId, setEntryId] = React.useState("");
  const [amountText, setAmountText] = React.useState(bank?.money.amount ?? "");
  const [moneyId, setMoneyId] = React.useState<number | null>(accounts.length === 1 ? accounts[0].id : null);
  const [toId, setToId] = React.useState<number | null>(null);
  const [date, setDate] = React.useState(() => bank?.money.day ?? businessToday());
  const [note, setNote] = React.useState(() => (bank?.money.description ?? "").slice(0, 250));
  const [files, setFiles] = React.useState<File[]>([]);
  // One key per entry: a double click or a retry after a lost answer gives the same entry.
  const [key, setKey] = React.useState(newClientRequestId);
  const [checked, setChecked] = React.useState(false);
  const [formError, setFormError] = React.useState<FormError | null>(null);

  const busy = post.isPending || attach.isPending;
  const move = tab === "MOVE";
  const choices = move ? [] : entriesOf(entries, tab);
  const entry = choices.find((e) => String(e.id) === entryId);
  // The bank account's own side is known: money that came in by moving it went to this account.
  const own = accounts.filter((a) => a.id === bank?.accountId);
  const ownIsTo = own.length > 0 && move && bank?.direction === "IN";
  const ownIsFrom = own.length > 0 && !ownIsTo;
  const others = accounts.filter((a) => a.id !== bank?.accountId);
  const fromChoices = ownIsFrom ? own : ownIsTo ? others : accounts;
  const toChoices = ownIsTo ? own : ownIsFrom ? others : accounts;
  const from = ownIsFrom ? own[0] : fromChoices.find((a) => a.id === moneyId);
  const to = ownIsTo ? own[0] : toChoices.find((a) => a.id === toId);
  const amount = parseAmount(amountText);
  const amountOk = amount !== null && amount !== "0.00";
  const otherId = move ? to?.id : entry?.account_id;
  const what = move ? t("money.moveName") : entry ? accountName(entry, locale) : "";

  const errors = {
    entry: !move && !entry ? t(tab === "PAY" ? "money.errPay" : "money.errReceive") : "",
    amount: amountOk ? "" : t(amount === null ? "entry.errAmountFormat" : "money.errAmount"),
    money: from ? "" : t("money.errAccount"),
    to: !move ? "" : !to ? t("money.errAccount") : to.id === from?.id ? t("money.errSameAccount") : "",
    date: date ? "" : t("posting.errStartRequired"),
  };
  const shown = (name: keyof typeof errors) => (checked ? errors[name] : "");
  const ready = Object.values(errors).every((error) => !error);

  const pickTab = (next: string) => {
    setTab(next as MoneyTab);
    setEntryId("");
    setChecked(false);
    setFormError(null);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setChecked(true);
    setFormError(null);
    if (!ready || !amount || !from || otherId === undefined) return;
    const description = [what, note.trim()].filter(Boolean).join(" · ");
    const values = {
      entry_date: date,
      description,
      lines: linesFor(tab, from.id, otherId, amount),
      ...(bank ? { bank_transaction_id: bank.money.transactionId } : {}),
    };
    post.mutateAsync({ key, values }).then(
      async (saved) => {
        toast.success(t("money.saved", { what, amount: formatMoney(amount) }));
        // the entry stands even when a file is refused, so the form is done either way
        const { refused } = files.length > 0 ? await attach.mutateAsync({ type: "JOURNAL_ENTRY", id: saved.id, files }) : { refused: [] };
        if (refused.length > 0) {
          const reason = refused.map((file) => `${file.name}: ${fileProblem(t, file.error)}`).join(" ");
          toast.error(t("money.fileFailed"), { description: t("money.fileFailedHint", { reason }), duration: 15_000 });
        }
        if (onSaved) {
          onSaved();
          return;
        }
        setFiles([]);
        setKey(newClientRequestId());
        setEntryId("");
        setAmountText("");
        setNote("");
        setChecked(false);
      },
      (error) => setFormError(errorOf(t, error)),
    );
  };

  const accountLabel = (id: number) => {
    const account = chart.find((a) => a.id === id);
    return account ? `${account.code} ${accountName(account, locale)}` : "";
  };

  const form = (
      <form onSubmit={submit} className={cn("flex flex-col gap-4", !bank && "p-[18px]")} noValidate aria-label={t("money.formTitle")}>
        {bank ? <BankMoneyNote bank={bank.money} /> : null}
        <FilterStrip
          ariaLabel={t("money.kind")}
          value={tab}
          onChange={pickTab}
          options={tabs.map((value) => ({ key: value, label: t(`money.tab_${value}`) }))}
        />
        {move ? null : (
          <Field id="money-entry" label={t(tab === "PAY" ? "money.whatPay" : "money.whatReceive")} error={shown("entry")}>
            <Select
              key={tab}
              id="money-entry"
              value={entryId}
              onChange={setEntryId}
              placeholder={t("money.choose")}
              invalid={!!shown("entry")}
              describedBy={shown("entry") ? "money-entry-note" : undefined}
              options={choices.map((e) => ({ value: String(e.id), label: accountName(e, locale) }))}
            />
            <p className="text-[11.5px] text-[var(--muted)]">
              {t("money.notInList")}{" "}
              <Link href="/accounting-setup?tab=everyday" className="underline">
                {t("money.addToList")}
              </Link>
            </p>
          </Field>
        )}
        {bank ? null : <UseDocuments tab={tab} />}
        <Field id="money-amount" label={t("money.amount")} error={shown("amount")}>
          <input
            id="money-amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            readOnly={!!bank}
            aria-invalid={!!shown("amount")}
            aria-describedby={shown("amount") ? "money-amount-note" : undefined}
            className={cn(passwordFieldClass, "tnum max-w-[240px] text-right text-[15px]", shown("amount") && "border-[var(--danger)]")}
            value={amountText}
            onChange={(e) => setAmountText(e.currentTarget.value)}
          />
        </Field>
        <AccountChoice
          name="money-account"
          legend={t(tab === "RECEIVE" ? "money.into" : "money.from")}
          accounts={fromChoices}
          value={from?.id ?? null}
          onChange={setMoneyId}
          error={shown("money")}
        />
        {move ? (
          <AccountChoice name="money-to" legend={t("money.to")} accounts={toChoices} value={to?.id ?? null} onChange={setToId} error={shown("to")} />
        ) : null}
        <div className="grid gap-4 sm:grid-cols-[180px_minmax(0,1fr)]">
          <Field id="money-date" label={t("money.date")} error={shown("date")}>
            <DateInput
              id="money-date"
              value={date}
              onChange={setDate}
              max={businessToday()}
              disabled={!!bank}
              invalid={!!shown("date")}
              describedBy={shown("date") ? "money-date-note" : undefined}
            />
          </Field>
          <Field id="money-note" label={t("money.note")}>
            <input
              id="money-note"
              autoComplete="off"
              maxLength={250}
              placeholder={t("money.noteExample")}
              className={passwordFieldClass}
              value={note}
              onChange={(e) => setNote(e.currentTarget.value)}
            />
          </Field>
        </div>
        <div role="group" aria-labelledby="money-file" className="flex flex-col gap-[5px]">
          <span id="money-file" className="text-[12px] font-medium">
            {t("money.file")}
          </span>
          {files.length > 0 ? (
            <ul className="flex flex-col gap-1">
              {files.map((file, index) => (
                <li key={index} className="flex items-center gap-2 text-[13px]">
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{file.name}</span>
                  <span className="flex-none text-[12px] text-[var(--muted)]">{formatFileSize(file.size)}</span>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={t("money.fileDrop", { name: file.name })}
                    onClick={() => setFiles((list) => list.filter((_, i) => i !== index))}
                  >
                    <X aria-hidden className="h-4 w-4" />
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          <FileDrop onFiles={(more) => setFiles((list) => [...list, ...more])} disabled={busy} />
        </div>
        {ready && amount && from && otherId !== undefined ? (
          <div className="rounded-[var(--r-md)] border border-[var(--border)] px-3 py-2 text-[13px]" data-testid="money-summary">
            <p role="status">
              {t(`money.sum_${tab}`, {
                what,
                amount: formatMoney(amount),
                account: accountName(from, locale),
                to: to ? accountName(to, locale) : "",
                date: formatDocDate(date, locale),
              })}
            </p>
            <details className="mt-1 text-[12.5px] text-[var(--muted)]">
              <summary className="w-fit cursor-pointer">{t("money.howPosted")}</summary>
              <ul className="mt-1 flex flex-col gap-1">
                {linesFor(tab, from.id, otherId, amount).map((line) => {
                  const debit = line.debit !== "0.00";
                  return (
                    <li key={line.account_id} className="flex justify-between gap-3">
                      <span>
                        {t(debit ? "posting.debit" : "posting.credit")} {accountLabel(line.account_id)}
                      </span>
                      <span className="tnum">{formatMoney(debit ? line.debit : line.credit, "")}</span>
                    </li>
                  );
                })}
              </ul>
            </details>
          </div>
        ) : null}
        <FormAlert error={formError} />
        <div className="flex flex-wrap items-center justify-end gap-3">
          {bank ? null : <p className="mr-auto text-[12px] text-[var(--muted)]">{t("money.canUndo")}</p>}
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? t("gl.saving") : t("gl.save")}
          </Button>
        </div>
      </form>
  );
  return bank ? form : <Panel aria-label={t("money.formTitle")}>{form}</Panel>;
}
