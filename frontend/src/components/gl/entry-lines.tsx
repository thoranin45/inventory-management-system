"use client";

import * as React from "react";
import { Plus, Scale, Trash2 } from "lucide-react";

import { passwordFieldClass } from "@/components/account/change-password-form";
import { SupplierPicker } from "@/components/payables/payables-parts";
import { CustomerPicker } from "@/components/payments/payment-parts";
import { Button } from "@/components/ui/button";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Select } from "@/components/ui/select";
import type { GlAccount, PostingSetup } from "@/lib/api/schemas/gl";
import { useI18n } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { balancingLine, lineErrors, newLine, partyOf, totalsOf, type DraftLine } from "./entry-lines-model";
import { Words } from "./help";
import { accountName } from "./parts";

const COLUMNS = "md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_132px_132px_36px]";
const LABEL = "text-[12px] font-medium md:sr-only";

/**
 * GL2: the lines of an entry being typed, with running totals. Filling in one
 * side empties the other. A line on the receivable or payable account also
 * says whose it is.
 */
export function EntryLines({
  lines,
  onChange,
  accounts,
  setup,
  showErrors,
  balanceAccountId = "",
}: {
  lines: DraftLine[];
  onChange: (lines: DraftLine[]) => void;
  accounts: GlAccount[];
  setup: PostingSetup;
  showErrors: boolean;
  /** account of the line that takes up the difference; empty = the user chooses */
  balanceAccountId?: string;
}) {
  const { t, locale } = useI18n();
  const root = React.useRef<HTMLDivElement>(null);
  const [focusKey, setFocusKey] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (focusKey) root.current?.querySelector<HTMLElement>(`#entry-${focusKey}-account`)?.focus();
  }, [focusKey]);

  const totals = totalsOf(lines);
  const balanced = totals.difference === "0.00";
  const add = (line: DraftLine) => {
    onChange([...lines, line]);
    setFocusKey(line.key);
  };
  const change = (key: string, values: Partial<DraftLine>) =>
    onChange(lines.map((line) => (line.key === key ? { ...line, ...values } : line)));
  const pickAccount = (line: DraftLine, accountId: string) => {
    const party = partyOf(setup, accountId);
    change(line.key, {
      accountId,
      customer: party === "customer" ? line.customer : null,
      supplier: party === "supplier" ? line.supplier : null,
    });
  };

  return (
    <div ref={root} className="flex flex-col gap-3">
      <Words terms={["debit", "credit"]} />
      <div aria-hidden className={cn("hidden gap-2 px-3 text-[11.5px] text-[var(--muted)] md:grid", COLUMNS)}>
        <span>{t("gl.colAccount")}</span>
        <span>{t("entry.note")}</span>
        <span className="text-right">{t("posting.debit")}</span>
        <span className="text-right">{t("posting.credit")}</span>
      </div>
      <ol className="flex flex-col gap-2">
        {lines.map((line, i) => {
          const id = `entry-${line.key}`;
          const n = i + 1;
          const errors = showErrors ? lineErrors(line) : {};
          const party = partyOf(setup, line.accountId) ?? (line.customer ? "customer" : line.supplier ? "supplier" : null);
          const options = accounts
            .filter((a) => !a.is_group && (a.is_active || String(a.id) === line.accountId))
            .map((a) => ({ value: String(a.id), code: a.code, label: accountName(a, locale) }));
          const side = (name: "debit" | "credit") => (
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${id}-${name}`} className={LABEL}>
                {t(name === "debit" ? "posting.debit" : "posting.credit")}
              </label>
              <input
                id={`${id}-${name}`}
                aria-label={t(name === "debit" ? "entry.debitOf" : "entry.creditOf", { n })}
                aria-invalid={!!errors.amount}
                aria-describedby={errors.amount ? `${id}-amount-error` : undefined}
                inputMode="decimal"
                autoComplete="off"
                placeholder="0.00"
                className={cn(passwordFieldClass, "tnum text-right", errors.amount && "border-[var(--danger)]")}
                value={line[name]}
                onChange={(e) => {
                  const value = e.currentTarget.value;
                  change(line.key, value === "" ? { [name]: "" } : { debit: "", credit: "", [name]: value });
                }}
              />
            </div>
          );
          return (
            <li
              key={line.key}
              aria-label={t("entry.lineNo", { n })}
              className="rounded-[var(--r-md)] border border-[var(--border)] p-3 md:py-2"
            >
              <div className={cn("grid grid-cols-2 items-start gap-2", COLUMNS)}>
                <div className="col-span-2 flex min-w-0 flex-col gap-1 md:col-span-1">
                  <label htmlFor={`${id}-account`} className={LABEL}>
                    {t("gl.colAccount")}
                  </label>
                  <Select
                    id={`${id}-account`}
                    ariaLabel={t("entry.accountOf", { n })}
                    value={line.accountId}
                    onChange={(value) => pickAccount(line, value)}
                    options={options}
                    placeholder={t("posting.chooseAccount")}
                    invalid={!!errors.account}
                    describedBy={errors.account ? `${id}-account-error` : undefined}
                  />
                </div>
                <div className="col-span-2 flex min-w-0 flex-col gap-1 md:col-span-1">
                  <label htmlFor={`${id}-note`} className={LABEL}>
                    {t("entry.note")}
                  </label>
                  <input
                    id={`${id}-note`}
                    aria-label={t("entry.noteOf", { n })}
                    autoComplete="off"
                    maxLength={300}
                    className={passwordFieldClass}
                    value={line.description}
                    onChange={(e) => change(line.key, { description: e.currentTarget.value })}
                  />
                </div>
                {side("debit")}
                {side("credit")}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={t("entry.removeLine", { n })}
                  className="col-span-2 justify-self-end md:col-span-1 md:mt-[3px]"
                  onClick={() => onChange(lines.filter((other) => other.key !== line.key))}
                >
                  <Trash2 aria-hidden className="h-4 w-4" />
                </Button>
              </div>
              {party ? (
                <div className="mt-2 max-w-[420px]">
                  {party === "customer" ? (
                    <CustomerPicker id={`${id}-party`} value={line.customer} onPick={(customer) => change(line.key, { customer })} />
                  ) : (
                    <SupplierPicker id={`${id}-party`} value={line.supplier} onPick={(supplier) => change(line.key, { supplier })} />
                  )}
                </div>
              ) : null}
              {errors.account ? (
                <p id={`${id}-account-error`} className="mt-1 text-[12px] text-[var(--danger)]">
                  {t(errors.account)}
                </p>
              ) : null}
              {errors.amount ? (
                <p id={`${id}-amount-error`} className="mt-1 text-[12px] text-[var(--danger)]">
                  {t(errors.amount)}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={() => add(newLine())}>
          <Plus aria-hidden className="h-4 w-4" />
          {t("entry.addLine")}
        </Button>
        {balanced ? null : (
          <Button type="button" size="sm" variant="ghost" onClick={() => add(balancingLine(lines, balanceAccountId))}>
            <Scale aria-hidden className="h-4 w-4" />
            {t("entry.addDifference")}
          </Button>
        )}
      </div>
      <dl
        aria-live="polite"
        className="grid grid-cols-3 gap-3 rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface-sunken)] p-3 text-[13px]"
      >
        <div>
          <dt className="text-[11.5px] text-[var(--muted)]">{t("entry.totalDebit")}</dt>
          <dd className="font-semibold">
            <MoneyDisplay value={totals.debit} symbol="" />
          </dd>
        </div>
        <div>
          <dt className="text-[11.5px] text-[var(--muted)]">{t("entry.totalCredit")}</dt>
          <dd className="font-semibold">
            <MoneyDisplay value={totals.credit} symbol="" />
          </dd>
        </div>
        <div>
          <dt className="text-[11.5px] text-[var(--muted)]">{t("entry.difference")}</dt>
          <dd className={cn("font-semibold", balanced ? "text-[var(--success)]" : "text-[var(--danger)]")}>
            {balanced ? t("entry.balanced") : <MoneyDisplay value={totals.difference.replace("-", "")} symbol="" />}
          </dd>
        </div>
      </dl>
    </div>
  );
}
