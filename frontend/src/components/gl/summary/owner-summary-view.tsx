"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, Banknote } from "lucide-react";

import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { previousMonth } from "@/lib/api/schemas/accounting-pack";
import type { ProfitAndLoss } from "@/lib/api/schemas/gl-reports";
import { isAdmin } from "@/lib/auth/permissions";
import { businessToday } from "@/lib/business-date";
import { compareDecimals, isZero, subtractDecimals, sumDecimals } from "@/lib/decimal";
import { formatDocDate, formatMoney } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useGlAccounts } from "@/lib/query/gl";
import { useBalanceSheet, useProfitAndLoss } from "@/lib/query/gl-reports";
import { useApAging } from "@/lib/query/payables";
import { useArAging } from "@/lib/query/payments";
import { cn } from "@/lib/utils";
import { accountName } from "../parts";
import { BasisNote, CARD } from "../reports/report-parts";

/** How many customers or suppliers a card names before it says "and n more". */
const NAMED = 5;
const NOTE = "text-[12.5px] text-[var(--muted)]";
const ROW = "flex items-baseline justify-between gap-3";

interface Query {
  isLoading: boolean;
  error: unknown;
  refetch: () => unknown;
}

/** One question and its answer. Each card loads and fails on its own. */
function Question({
  title,
  about,
  queries,
  link,
  children,
}: {
  title: string;
  about: string;
  queries: Query[];
  link: { href: string; text: string };
  children: () => React.ReactNode;
}) {
  const id = React.useId();
  const failed = queries.filter((query) => query.error);
  return (
    <section aria-labelledby={id} className={cn(CARD, "flex min-w-0 flex-col gap-3 p-4")}>
      <div>
        <h2 id={id} className="text-[15px] font-semibold">
          {title}
        </h2>
        <p className={NOTE}>{about}</p>
      </div>
      {failed.length > 0 ? (
        <ErrorState error={failed[0].error} onRetry={() => failed.forEach((query) => void query.refetch())} />
      ) : queries.some((query) => query.isLoading) ? (
        <LoadingState />
      ) : (
        children()
      )}
      <Link href={link.href} className="mt-auto inline-flex items-center gap-1 self-start pt-1 text-[13px] font-medium text-[var(--accent)] hover:underline">
        {link.text}
        <ArrowRight aria-hidden className="h-3.5 w-3.5" />
      </Link>
    </section>
  );
}

function Answer({ children, bad }: { children: React.ReactNode; bad?: boolean }) {
  return <p className={cn("tnum text-[24px] font-semibold leading-tight", bad && "text-[var(--danger)]")}>{children}</p>;
}

/** "Profit ฿100.00" or "Loss ฿100.00": the word says it, not a minus sign. */
function useProfitText() {
  const { t } = useI18n();
  return (net: string) =>
    t(compareDecimals(net, "0") < 0 ? "ownerSummary.loss" : "ownerSummary.profit", { amount: formatMoney(net.replace(/^-/, "")) });
}

const nothingPosted = ({ basis, revenue, expense }: ProfitAndLoss) =>
  !basis.posting_enabled && [revenue, expense].every(({ total }) => isZero(total.period) && isZero(total.year));

function Profit({ today }: { today: string }) {
  const { t, locale } = useI18n();
  const profitText = useProfitText();
  const from = `${today.slice(0, 7)}-01`;
  const [lastFrom, lastTo] = previousMonth(today);
  const month = useProfitAndLoss({ date_from: from, date_to: today });
  const last = useProfitAndLoss({ date_from: lastFrom, date_to: lastTo });
  return (
    <Question
      title={t("ownerSummary.profitTitle")}
      about={t("ownerSummary.period", { from: formatDocDate(from, locale), to: formatDocDate(today, locale) })}
      queries={[month, last]}
      link={{ href: "/accounting-reports?tab=profit", text: t("ownerSummary.profitLink") }}
    >
      {() => {
        if (!month.data || !last.data) return null;
        if (nothingPosted(month.data)) return <p className="text-[13px]">{t("ownerSummary.unknown")}</p>;
        const { net_profit: net, revenue, expense, year_start } = month.data;
        return (
          <>
            <Answer bad={compareDecimals(net.period, "0") < 0}>{profitText(net.period)}</Answer>
            <dl className="flex flex-col gap-1 text-[13px]">
              <div className={ROW}>
                <dt>{t("ownerSummary.income")}</dt>
                <MoneyDisplay as="dd" value={revenue.total.period} />
              </div>
              <div className={ROW}>
                <dt>{t("ownerSummary.costs")}</dt>
                <MoneyDisplay as="dd" value={expense.total.period} />
              </div>
              <div className={cn(ROW, "mt-1 border-t border-[var(--border)] pt-2 text-[var(--muted)]")}>
                <dt>{t("ownerSummary.lastMonth")}</dt>
                <dd className="tnum">{profitText(last.data.net_profit.period)}</dd>
              </div>
              <div className={cn(ROW, "text-[var(--muted)]")}>
                <dt>{t("ownerSummary.year", { date: formatDocDate(year_start, locale) })}</dt>
                <dd className="tnum">{profitText(net.year)}</dd>
              </div>
            </dl>
            <p className={NOTE}>{t("ownerSummary.profitNote")}</p>
          </>
        );
      }}
    </Question>
  );
}

function MoneyLeft({ today }: { today: string }) {
  const { t, locale } = useI18n();
  const chart = useGlAccounts();
  const sheet = useBalanceSheet({ as_of: today });
  const amounts = new Map(sheet.data?.asset.rows.map((row) => [row.id, row.amount]));
  const accounts = (chart.data ?? [])
    .map((account) => ({ ...account, amount: amounts.get(account.id) ?? "0.00" }))
    .filter((account) => account.is_money && (account.is_active || !isZero(account.amount)));
  const total = sumDecimals(accounts.map((account) => account.amount), 2);
  const basis = sheet.data?.basis;
  const nothingYet = !basis?.posting_enabled && !basis?.opening_balances && accounts.every((account) => isZero(account.amount));
  return (
    <Question
      title={t("ownerSummary.moneyTitle")}
      about={t("ownerSummary.asOf", { date: formatDocDate(today, locale) })}
      queries={[chart, sheet]}
      link={
        accounts.length > 0
          ? { href: "/accounting-reports?tab=balance", text: t("ownerSummary.moneyLink") }
          : { href: "/money", text: t("ownerSummary.moneySetup") }
      }
    >
      {() =>
        accounts.length === 0 ? (
          <p className="text-[13px]">{t("ownerSummary.moneyNone")}</p>
        ) : nothingYet ? (
          <p className="text-[13px]">{t("ownerSummary.unknown")}</p>
        ) : (
          <>
            <Answer bad={compareDecimals(total, "0") < 0}>{formatMoney(total)}</Answer>
            <ul className="flex flex-col gap-1 text-[13px]">
              {accounts.map((account) => (
                <li key={account.id}>
                  <div className={ROW}>
                    <Link href={`/accounting-reports?tab=ledger&account=${account.id}`} className="min-w-0 underline-offset-2 hover:underline">
                      {accountName(account, locale)}
                    </Link>
                    <MoneyDisplay value={account.amount} />
                  </div>
                  {compareDecimals(account.amount, "0") < 0 ? (
                    <p className="text-[12.5px] text-[var(--warning)]">{t("ownerSummary.moneyNegative")}</p>
                  ) : null}
                </li>
              ))}
            </ul>
            <p className={NOTE}>{t("ownerSummary.moneyNote")}</p>
          </>
        )
      }
    </Question>
  );
}

interface Owed {
  id: number;
  name: string;
  href: string;
  total: string;
  not_due: string;
  oldest: string | null | undefined;
}

/** What is outstanding, how much of it is late, and the largest names. */
function OwedAnswer({ totals, count, rows, none, note }: { totals: { total: string; not_due: string }; count: string; rows: Owed[]; none: string; note: string }) {
  const { t, locale } = useI18n();
  const late = subtractDecimals(totals.total, totals.not_due, 2);
  if (rows.length === 0) {
    return (
      <>
        <p className="text-[13px]">{none}</p>
        <p className={NOTE}>{note}</p>
      </>
    );
  }
  return (
    <>
      <div>
        <Answer>{formatMoney(totals.total)}</Answer>
        <p className="mt-1 text-[13px]">
          {count} ·{" "}
          {isZero(late) ? t("ownerSummary.noneOverdue") : <span className="font-medium text-[var(--warning)]">{t("ownerSummary.overdue", { amount: formatMoney(late) })}</span>}
        </p>
      </div>
      <ul className="flex flex-col gap-[6px] text-[13px]">
        {rows.slice(0, NAMED).map((row) => {
          const lateHere = subtractDecimals(row.total, row.not_due, 2);
          return (
            <li key={row.id}>
              <div className={ROW}>
                <Link href={row.href} className="min-w-0 underline-offset-2 hover:underline">
                  {row.name}
                </Link>
                <MoneyDisplay value={row.total} />
              </div>
              {isZero(lateHere) || !row.oldest ? null : (
                <p className="text-[12.5px] text-[var(--warning)]">
                  {t("ownerSummary.overdueSince", { amount: formatMoney(lateHere), date: formatDocDate(row.oldest, locale) })}
                </p>
              )}
            </li>
          );
        })}
        {rows.length > NAMED ? <li className="text-[var(--muted)]">{t("ownerSummary.more", { n: rows.length - NAMED })}</li> : null}
      </ul>
      <p className={NOTE}>{note}</p>
    </>
  );
}

const openDocuments = (page: string, name: string) => `/${page}?status=OPEN&search=${encodeURIComponent(name)}`;

function OwedToUs({ today }: { today: string }) {
  const { t, locale } = useI18n();
  const aging = useArAging(today);
  return (
    <Question
      title={t("ownerSummary.arTitle")}
      about={t("ownerSummary.asOf", { date: formatDocDate(today, locale) })}
      queries={[aging]}
      link={{ href: "/ar-aging", text: t("ownerSummary.arLink") }}
    >
      {() =>
        aging.data ? (
          <OwedAnswer
            totals={aging.data.totals}
            count={t("ownerSummary.arCount", { n: aging.data.totals.invoice_count })}
            rows={aging.data.rows.map((row) => ({
              id: row.customer_id,
              name: row.customer_name ?? "—",
              href: openDocuments("invoices", row.customer_name ?? ""),
              total: row.total,
              not_due: row.not_due,
              oldest: row.oldest_due_date,
            }))}
            none={t("ownerSummary.arNone")}
            note={t("ownerSummary.arNote")}
          />
        ) : null
      }
    </Question>
  );
}

function OwedByUs({ today }: { today: string }) {
  const { t, locale } = useI18n();
  const aging = useApAging(today);
  return (
    <Question
      title={t("ownerSummary.apTitle")}
      about={t("ownerSummary.asOf", { date: formatDocDate(today, locale) })}
      queries={[aging]}
      link={{ href: "/ap-aging", text: t("ownerSummary.apLink") }}
    >
      {() =>
        aging.data ? (
          <OwedAnswer
            totals={aging.data.totals}
            count={t("ownerSummary.apCount", { n: aging.data.totals.bill_count })}
            rows={aging.data.rows.map((row) => ({
              id: row.supplier_id,
              name: row.supplier_name ?? "—",
              href: openDocuments("supplier-bills", row.supplier_name ?? ""),
              total: row.total,
              not_due: row.not_due,
              oldest: row.oldest_due_date,
            }))}
            none={t("ownerSummary.apNone")}
            note={t("ownerSummary.apNote")}
          />
        ) : null
      }
    </Question>
  );
}

/** What the ledger is missing today. It asks for the same report as the profit card, so there is no second request. */
function Incomplete({ today }: { today: string }) {
  const { data } = useProfitAndLoss({ date_from: `${today.slice(0, 7)}-01`, date_to: today });
  return data ? <BasisNote basis={data.basis} /> : null;
}

/**
 * Four questions a shop owner asks, answered from the reports that already
 * exist: profit and money from the ledger, who owes whom from the documents
 * (Admin only). Nothing is worked out here that a report does not show.
 */
export function OwnerSummaryView() {
  const { t } = useI18n();
  const { user } = useSession();
  const today = React.useMemo(() => businessToday(), []);
  if (!isAdmin(user.role)) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("ownerSummary.title")} />
        <EmptyState title={t("gl.adminsOnlyTitle")} message={t("ownerSummary.adminsOnlyBody")} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("ownerSummary.title")}
        subtitle={t("ownerSummary.subtitle")}
        actions={
          <Button asChild variant="primary">
            <Link href="/money">
              <Banknote aria-hidden className="h-4 w-4" />
              {t("money.formTitle")}
            </Link>
          </Button>
        }
      />
      <Incomplete today={today} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Profit today={today} />
        <MoneyLeft today={today} />
        <OwedToUs today={today} />
        <OwedByUs today={today} />
      </div>
      <p className={NOTE}>{t("glReports.notChecked")}</p>
    </div>
  );
}
