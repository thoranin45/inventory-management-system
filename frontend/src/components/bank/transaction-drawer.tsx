"use client";

import * as React from "react";
import Link from "next/link";
import { Ban, Link2, Undo2 } from "lucide-react";
import { toast } from "sonner";

import { passwordFieldClass } from "@/components/account/change-password-form";
import { Field, FormAlert, type FormError } from "@/components/gl/parts";
import { Row } from "@/components/invoices/doc-parts";
import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import type { BankTransaction, MatchKind, Suggestion } from "@/lib/api/schemas/bank";
import { formatBusinessDateTime, formatDocDate, formatMoney } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useBankTransaction, useTransactionAction } from "@/lib/query/bank";
import { bankError, documentHref, KIND_LABEL, REASON_LABEL, shortClock, suggestionNumber } from "./bank-copy";
import { SignedMoney } from "./parts";

/** What to open next for a transaction that has no document yet. */
export type RecordKind = "payment" | "entry";
type OnRecord = (transaction: BankTransaction, kind: RecordKind, suggestion: Suggestion | null) => void;

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="wc-section-label">{title}</h3>
      {children}
    </section>
  );
}

const CARD = "flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border)] p-3 text-[13px]";

function SuggestionCard({ transaction, item, busy, onMatch, onRecord }: {
  transaction: BankTransaction;
  item: Suggestion;
  busy: boolean;
  onMatch: (kind: MatchKind, id: number) => void;
  onRecord: OnRecord;
}) {
  const { t, locale } = useI18n();
  const recorded = item.kind === "RECEIPT" || item.kind === "VOUCHER" || item.kind === "ENTRY";
  const number = suggestionNumber(t, item);
  return (
    <li className={CARD}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="font-semibold">
          {t(recorded ? KIND_LABEL[item.kind as MatchKind] : item.kind === "INVOICES" ? "bank.unpaidInvoices" : "bank.unpaidBills")}{" "}
          <span className="mono">{number}</span>
        </span>
        <MoneyDisplay value={item.amount} className="font-semibold" />
      </div>
      <p className="text-[12.5px] text-[var(--muted)]">
        {[item.party_name, item.date ? formatDocDate(item.date, locale) : null].filter(Boolean).join(" · ")}
      </p>
      {item.documents.length > 1 ? (
        <ul className="flex flex-col gap-1 text-[12.5px]">
          {item.documents.map((d) => (
            <li key={d.id} className="flex justify-between gap-3">
              <span className="mono">{d.number ?? `#${d.id}`}</span>
              <MoneyDisplay value={d.balance} symbol="" />
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {item.reasons.map((reason) => (
          <StatusBadge key={reason} tone="success" label={t(REASON_LABEL[reason])} />
        ))}
        <Button
          size="sm"
          variant="primary"
          className="ml-auto"
          disabled={busy}
          aria-label={`${t(recorded ? "bank.match" : transaction.direction === "IN" ? "bank.recordReceipt" : "bank.recordVoucher")} ${number}`}
          onClick={() => (recorded && item.id !== undefined ? onMatch(item.kind as MatchKind, item.id) : onRecord(transaction, "payment", item))}
        >
          {recorded ? <Link2 aria-hidden className="h-4 w-4" /> : null}
          {t(recorded ? "bank.match" : transaction.direction === "IN" ? "bank.recordReceipt" : "bank.recordVoucher")}
        </Button>
      </div>
    </li>
  );
}

function IgnoreForm({ busy, onIgnore, onCancel }: { busy: boolean; onIgnore: (reason: string) => void; onCancel: () => void }) {
  const { t } = useI18n();
  const [reason, setReason] = React.useState("");
  const [checked, setChecked] = React.useState(false);
  const error = checked && !reason.trim() ? t("bank.errReason") : "";
  return (
    <form
      className={CARD}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setChecked(true);
        if (reason.trim()) onIgnore(reason.trim());
      }}
    >
      <Field id="bank-ignore" label={t("bank.ignoreWhy")} hint={t("bank.ignoreHint")} error={error}>
        <input
          id="bank-ignore"
          autoFocus
          autoComplete="off"
          maxLength={200}
          placeholder={t("bank.ignoreExample")}
          aria-invalid={!!error}
          aria-describedby="bank-ignore-note"
          className={passwordFieldClass}
          value={reason}
          onChange={(e) => setReason(e.currentTarget.value)}
        />
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t("gl.cancel")}
        </Button>
        <Button type="submit" size="sm" variant="primary" disabled={busy}>
          {t("bank.ignoreConfirm")}
        </Button>
      </div>
    </form>
  );
}

function Open({ transaction, busy, onMatch, onIgnore, onRecord }: {
  transaction: BankTransaction;
  busy: boolean;
  onMatch: (kind: MatchKind, id: number) => void;
  onIgnore: (reason: string) => void;
  onRecord: OnRecord;
}) {
  const { t } = useI18n();
  const [ignoring, setIgnoring] = React.useState(false);
  const into = transaction.direction === "IN";
  const { suggestions, suggestion_count: total } = transaction;
  return (
    <>
      <Block title={t("bank.suggestions")}>
        {suggestions.length > 0 ? (
          <>
            <p className="text-[12.5px] text-[var(--muted)]">
              {total > suggestions.length ? t("bank.suggestionsSome", { shown: suggestions.length, n: total }) : t("bank.suggestionsHint")}
            </p>
            <ul className="flex flex-col gap-2">
              {suggestions.map((item, i) => (
                <SuggestionCard key={`${item.kind}-${item.id ?? i}`} transaction={transaction} item={item} busy={busy} onMatch={onMatch} onRecord={onRecord} />
              ))}
            </ul>
          </>
        ) : (
          <p className="text-[13px] text-[var(--muted)]">{t("bank.suggestionsNone")}</p>
        )}
      </Block>
      <Block title={t("bank.otherwise")}>
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <Button disabled={busy} onClick={() => onRecord(transaction, "payment", null)}>
            {t(into ? "bank.pickCustomer" : "bank.pickSupplier")}
          </Button>
          <Button disabled={busy} onClick={() => onRecord(transaction, "entry", null)}>
            {t(into ? "bank.otherIncome" : "bank.otherCost")}
          </Button>
          {ignoring ? null : (
            <Button variant="ghost" disabled={busy} onClick={() => setIgnoring(true)}>
              <Ban aria-hidden className="h-4 w-4" />
              {t("bank.ignore")}
            </Button>
          )}
        </div>
        {ignoring ? <IgnoreForm busy={busy} onIgnore={onIgnore} onCancel={() => setIgnoring(false)} /> : null}
      </Block>
    </>
  );
}

function Resolved({ transaction, busy, onReopen }: { transaction: BankTransaction; busy: boolean; onReopen: () => void }) {
  const { t, locale } = useI18n();
  const { matched } = transaction;
  return (
    <Block title={t(matched ? "bank.matchedWith" : "bank.ignored")}>
      <div className={CARD}>
        {matched ? (
          <p className="font-semibold">
            {t(KIND_LABEL[matched.kind])}{" "}
            <Link href={documentHref(matched.kind, matched.id)} className="mono underline">
              {matched.number}
            </Link>
          </p>
        ) : (
          <p className="[overflow-wrap:anywhere]">{transaction.ignore_reason}</p>
        )}
        <p className="text-[12.5px] text-[var(--muted)]">
          {t(transaction.matched_automatically ? "bank.byTheSystem" : "bank.byPerson", {
            name: transaction.resolved_by ?? "—",
            date: formatBusinessDateTime(transaction.resolved_at, locale),
          })}
        </p>
        <div>
          <Button size="sm" disabled={busy} onClick={onReopen}>
            <Undo2 aria-hidden className="h-4 w-4" />
            {t(matched ? "bank.unmatch" : "bank.reopen")}
          </Button>
        </div>
        {matched ? <p className="text-[12px] text-[var(--muted)]">{t("bank.unmatchHint")}</p> : null}
      </div>
    </Block>
  );
}

function Body({ id, onDone, onRecord }: { id: number; onDone: () => void; onRecord: OnRecord }) {
  const { t, locale } = useI18n();
  const { data, error, isLoading, refetch } = useBankTransaction(id);
  const act = useTransactionAction();
  const [formError, setFormError] = React.useState<FormError | null>(null);
  if (isLoading) return <LoadingState />;
  if (!data) return <ErrorState error={error} onRetry={() => void refetch()} />;

  const run = (values: Parameters<typeof act.mutateAsync>[0], done: (saved: BankTransaction) => void) => {
    setFormError(null);
    act.mutateAsync(values).then(done, (e) => setFormError(bankError(t, e)));
  };
  return (
    <>
      <div className="flex flex-col gap-1 text-[13px]">
        <SignedMoney direction={data.direction} amount={data.amount} className="text-[22px] font-semibold" />
        <p className="font-medium [overflow-wrap:anywhere]">{data.description || t("bank.noDescription")}</p>
        <Row label={t("posting.colDate")}>
          {formatDocDate(data.day, locale)} {shortClock(data.clock)}
        </Row>
        <Row label={t("bank.account")}>{data.bank_account_name}</Row>
        {data.balance !== null ? <Row label={t("bank.balanceAfter")}>{formatMoney(data.balance)}</Row> : null}
      </div>
      <FormAlert error={formError} />
      {data.status === "OPEN" ? (
        <Open
          transaction={data}
          busy={act.isPending}
          onRecord={onRecord}
          onMatch={(kind, documentId) =>
            run({ id, action: "match", json: { kind, id: documentId } }, (saved) => {
              toast.success(t("bank.matchedToast", { number: saved.matched?.number ?? "" }));
              onDone();
            })
          }
          onIgnore={(reason) =>
            run({ id, action: "ignore", json: { reason } }, () => {
              toast.success(t("bank.ignoredToast"));
              onDone();
            })
          }
        />
      ) : (
        <Resolved transaction={data} busy={act.isPending} onReopen={() => run({ id, action: "reopen" }, () => toast.success(t("bank.reopenedToast")))} />
      )}
    </>
  );
}

/** One movement of the statement: what it is probably for, or what it was matched with. */
export function TransactionDrawer({ id, open, onClose, onRecord }: { id: number | null; open: boolean; onClose: () => void; onRecord: OnRecord }) {
  const { t } = useI18n();
  return (
    <Drawer open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DrawerContent size="medium" title={t("bank.transaction")}>{id !== null ? <Body key={id} id={id} onDone={onClose} onRecord={onRecord} /> : null}</DrawerContent>
    </Drawer>
  );
}
