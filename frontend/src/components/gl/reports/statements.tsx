"use client";

import * as React from "react";

import { ScrollRegion } from "@/components/ui/scroll-region";
import { EmptyState } from "@/components/ui/states";
import type { BalanceSection, ProfitSection, TrialBalanceAmounts } from "@/lib/api/schemas/gl-reports";
import { formatDocDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useBalanceSheet, useProfitAndLoss, useTrialBalance } from "@/lib/query/gl-reports";
import { cn } from "@/lib/utils";
import { Help, Words, type Term } from "../help";
import type { Period } from "./report-params";
import { AccountLink, Amount, Balance, BasisNote, CARD, CELL, HEAD, ReportFrame } from "./report-parts";

interface TabProps {
  period: Period;
  onOpenAccount: (id: number) => void;
}

const NUMBER = "whitespace-nowrap text-right tabular-nums";
const TOTAL = "border-t border-[var(--border-strong)] font-semibold";

/* ---------------------------------------------------------------- profit and loss, balance sheet */

type StatementRow = ProfitSection["rows"][number] | BalanceSection["rows"][number];

/** The accounts of one side of a statement, indented by group. */
function AccountRows<Row extends StatementRow>({
  rows,
  amounts,
  onOpenAccount,
}: {
  rows: Row[];
  amounts: (row: Row) => string[];
  onOpenAccount: (id: number) => void;
}) {
  return rows.map((row) => (
    <tr key={row.id} className="border-b border-[var(--border)]">
      <td className={CELL} style={{ paddingLeft: 12 + row.level * 16 }}>
        <AccountLink account={row} onOpen={onOpenAccount} />
      </td>
      {amounts(row).map((value, i) => (
        <td key={i} className={cn(CELL, NUMBER, row.is_group && "font-semibold")}>
          <Amount value={value} zero />
        </td>
      ))}
    </tr>
  ));
}

function SectionHead({ title, help, span }: { title: string; help: Term; span: number }) {
  return (
    <tr className="border-b border-[var(--border)] bg-[var(--surface-sunken)]">
      <th scope="colgroup" colSpan={span} className={cn(CELL, "text-left text-[12px] font-semibold")}>
        {title}
        <Help term={help} />
      </th>
    </tr>
  );
}

function SumRow({ label, help, note, values, strong }: { label: string; help?: Term; note?: string; values: string[]; strong?: boolean }) {
  return (
    <tr className={cn(TOTAL, strong && "border-t-2 text-[14px]")}>
      <th scope="row" className={cn(CELL, "text-left font-semibold")}>
        {label}
        {help ? <Help term={help} /> : null}
        {note ? <span className="block text-[11.5px] font-normal text-[var(--muted)]">{note}</span> : null}
      </th>
      {values.map((value, i) => (
        <td key={i} className={cn(CELL, NUMBER)}>
          <Amount value={value} zero className={strong && value.startsWith("-") ? "text-[var(--danger)]" : undefined} />
        </td>
      ))}
    </tr>
  );
}

export function ProfitAndLossTab({ period, onOpenAccount }: TabProps) {
  const { t, locale } = useI18n();
  const query = useProfitAndLoss({ date_from: period.from, date_to: period.to });
  return (
    <ReportFrame query={query} about={t("glReports.aboutProfit")}>
      {(data) => {
        const dates = { from: formatDocDate(data.date_from, locale), to: formatDocDate(data.date_to, locale) };
        const caption = t("glReports.captionPeriod", { report: t("glReports.tabProfit"), ...dates });
        const amounts = (row: ProfitSection["total"]) => [row.period, row.year];
        return (
          <>
            <BasisNote basis={data.basis} />
            {data.revenue.rows.length + data.expense.rows.length === 0 ? (
              <EmptyState title={t("glReports.emptyTitle")} message={t("glReports.emptyBody")} />
            ) : (
              <ScrollRegion label={caption} className={cn(CARD, "max-w-[880px] overflow-x-auto")}>
                <table className="w-full border-collapse text-[13px]">
                  <caption className="px-3 py-3 text-left font-semibold">{caption}</caption>
                  <thead>
                    <tr className="border-y border-[var(--border)]">
                      <th scope="col" className={cn(CELL, HEAD, "text-left")}>{t("gl.colAccount")}</th>
                      <th scope="col" className={cn(CELL, HEAD, "text-right")}>{t("glReports.thisPeriod")}</th>
                      <th scope="col" className={cn(CELL, HEAD, "text-right")}>
                        {t("glReports.yearToDate")}
                        <span className="block text-[11px] font-normal">
                          {t("glReports.since", { date: formatDocDate(data.year_start, locale) })}
                        </span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <SectionHead title={t("gl.typeRevenue")} help="revenue" span={3} />
                    <AccountRows rows={data.revenue.rows} amounts={amounts} onOpenAccount={onOpenAccount} />
                    <SumRow label={t("glReports.totalRevenue")} values={amounts(data.revenue.total)} />
                    <SectionHead title={t("gl.typeExpense")} help="expense" span={3} />
                    <AccountRows rows={data.expense.rows} amounts={amounts} onOpenAccount={onOpenAccount} />
                    <SumRow label={t("glReports.totalExpense")} values={amounts(data.expense.total)} />
                    {data.gross_profit ? (
                      <SumRow
                        label={t("glReports.grossProfit")}
                        help="grossProfit"
                        note={t("glReports.grossProfitNote", { sales: data.gross_profit.sales_code, cost: data.gross_profit.cost_code })}
                        values={amounts(data.gross_profit)}
                      />
                    ) : null}
                    <SumRow
                      label={t("glReports.netProfit")}
                      help="netProfit"
                      note={t("glReports.netProfitNote")}
                      values={amounts(data.net_profit)}
                      strong
                    />
                  </tbody>
                </table>
              </ScrollRegion>
            )}
          </>
        );
      }}
    </ReportFrame>
  );
}

function BalanceTable({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const { t } = useI18n();
  return (
    <ScrollRegion label={title} className={cn(CARD, "overflow-x-auto self-start")}>
      <table className="w-full border-collapse text-[13px]">
        <caption className="sr-only">{title}</caption>
        <thead className="sr-only">
          <tr>
            <th scope="col">{t("gl.colAccount")}</th>
            <th scope="col">{t("posting.colAmount")}</th>
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </ScrollRegion>
  );
}

export function BalanceSheetTab({ period, onOpenAccount }: TabProps) {
  const { t, locale } = useI18n();
  const query = useBalanceSheet({ as_of: period.to });
  return (
    <ReportFrame query={query} about={t("glReports.aboutBalance")}>
      {(data) => {
        const amounts = (row: BalanceSection["rows"][number]) => [row.amount];
        const accounts = (section: BalanceSection) => (
          <AccountRows rows={section.rows} amounts={amounts} onOpenAccount={onOpenAccount} />
        );
        const profit = (label: string, value: string) => (
          <tr className="border-b border-[var(--border)]">
            <td className={CELL}>{label}</td>
            <td className={cn(CELL, NUMBER)}>
              <Amount value={value} zero />
            </td>
          </tr>
        );
        return (
          <>
            <BasisNote basis={data.basis} />
            <h2 className="text-[14px] font-semibold">
              {t("glReports.captionAsOf", { report: t("glReports.tabBalance"), date: formatDocDate(data.as_of, locale) })}
            </h2>
            <div className="grid items-start gap-4 lg:grid-cols-2">
              <BalanceTable title={t("gl.typeAsset")}>
                <SectionHead title={t("gl.typeAsset")} help="asset" span={2} />
                {accounts(data.asset)}
                <SumRow label={t("glReports.totalAssets")} values={[data.asset.total]} strong />
              </BalanceTable>
              <BalanceTable title={t("glReports.liabilitiesAndEquity")}>
                <SectionHead title={t("gl.typeLiability")} help="liability" span={2} />
                {accounts(data.liability)}
                <SumRow label={t("glReports.totalLiabilities")} values={[data.liability.total]} />
                <SectionHead title={t("gl.typeEquity")} help="equity" span={2} />
                {accounts(data.equity)}
                {Number(data.earlier_profit) === 0 ? null : profit(t("glReports.earlierProfit"), data.earlier_profit)}
                {profit(t("glReports.currentProfit", { date: formatDocDate(data.year_start, locale) }), data.current_profit)}
                <SumRow label={t("glReports.totalEquity")} values={[data.equity.total]} />
                <SumRow label={t("glReports.liabilitiesAndEquity")} values={[data.liabilities_and_equity]} strong />
              </BalanceTable>
            </div>
          </>
        );
      }}
    </ReportFrame>
  );
}

/* ---------------------------------------------------------------- trial balance */

const PAIRS = [
  ["brought_debit", "brought_credit", "glReports.brought"],
  ["debit", "credit", "glReports.moved"],
  ["closing_debit", "closing_credit", "glReports.closing"],
] as const;

/** One of the two sides is always zero. */
const net = (debit: string, credit: string) => (Number(debit) !== 0 ? debit : Number(credit) !== 0 ? `-${credit}` : "0.00");

function SixCells({ row }: { row: TrialBalanceAmounts }) {
  return PAIRS.flatMap(([debit, credit]) =>
    [debit, credit].map((key) => (
      <td key={key} className={cn(CELL, NUMBER, key === debit && "border-l border-[var(--border)]")}>
        <Amount value={row[key]} />
      </td>
    )),
  );
}

export function TrialBalanceTab({ period, onOpenAccount }: TabProps) {
  const { t, locale } = useI18n();
  const query = useTrialBalance({ date_from: period.from, date_to: period.to });
  return (
    <ReportFrame query={query} about={t("glReports.aboutTrial")}>
      {(data) => {
        const caption = t("glReports.captionPeriod", {
          report: t("glReports.tabTrial"),
          from: formatDocDate(data.date_from, locale),
          to: formatDocDate(data.date_to, locale),
        });
        const lines = [
          ...data.rows.map((row) => ({ key: row.code, row, name: <AccountLink account={row} onOpen={onOpenAccount} /> })),
          ...(data.earlier_profit ? [{ key: "earlier", row: data.earlier_profit, name: t("glReports.earlierProfit") }] : []),
        ];
        const agrees = data.totals.closing_debit === data.totals.closing_credit;
        return (
          <>
            <BasisNote basis={data.basis} />
            {lines.length === 0 ? (
              <EmptyState title={t("glReports.emptyTitle")} message={t("glReports.emptyBody")} />
            ) : (
              <>
                <h2 className="text-[14px] font-semibold">{caption}</h2>
                <Words terms={["debit", "credit", "brought"]} />
                {/* Eight columns don't fit a phone or a small tablet: one card per account there. */}
                <ul className="flex flex-col gap-2 lg:hidden" aria-label={caption}>
                  {lines.map(({ key, row, name }) => (
                    <li key={key} className={cn(CARD, "px-3 py-2 text-[13px]")}>
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="min-w-0">{name}</span>
                        <span className="font-semibold">
                          <Balance value={net(row.closing_debit, row.closing_credit)} />
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-3 text-[12px] text-[var(--muted)]">
                        <span>
                          {t("glReports.brought")} <Balance value={net(row.brought_debit, row.brought_credit)} />
                        </span>
                        <span>
                          {t("posting.debit")} <Amount value={row.debit} zero />
                        </span>
                        <span>
                          {t("posting.credit")} <Amount value={row.credit} zero />
                        </span>
                      </div>
                    </li>
                  ))}
                  <li className="flex flex-wrap items-baseline justify-between gap-x-3 px-3 py-2 text-[13px] font-semibold">
                    <span>{t("glReports.closingTotal")}</span>
                    <span>
                      {t("posting.debit")} <Amount value={data.totals.closing_debit} zero /> · {t("posting.credit")}{" "}
                      <Amount value={data.totals.closing_credit} zero />
                    </span>
                  </li>
                </ul>
                <ScrollRegion label={caption} className={cn(CARD, "hidden overflow-x-auto lg:block")}>
                  <table className="w-full border-collapse text-[13px]">
                    <caption className="sr-only">{caption}</caption>
                    <thead>
                      <tr>
                        <th scope="col" rowSpan={2} className={cn(CELL, HEAD, "text-left align-bottom")}>{t("gl.colAccount")}</th>
                        {PAIRS.map(([, , label]) => (
                          <th key={label} scope="colgroup" colSpan={2} className={cn(CELL, HEAD, "border-l border-[var(--border)] text-center")}>
                            {t(label)}
                          </th>
                        ))}
                      </tr>
                      <tr className="border-b border-[var(--border)]">
                        {PAIRS.flatMap(([debit, credit]) => [
                          <th key={debit} scope="col" className={cn(CELL, HEAD, "border-l border-[var(--border)] text-right")}>{t("posting.debit")}</th>,
                          <th key={credit} scope="col" className={cn(CELL, HEAD, "text-right")}>{t("posting.credit")}</th>,
                        ])}
                      </tr>
                    </thead>
                    <tbody>
                      {lines.map(({ key, row, name }) => (
                        <tr key={key} className="border-b border-[var(--border)]">
                          <td className={CELL}>{name}</td>
                          <SixCells row={row} />
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t-2 border-[var(--border-strong)] font-semibold">
                        <th scope="row" className={cn(CELL, "text-left")}>{t("posting.total")}</th>
                        <SixCells row={data.totals} />
                      </tr>
                    </tfoot>
                  </table>
                </ScrollRegion>
                {agrees ? <p className="text-[12.5px] text-[var(--success)]">{t("glReports.agrees")}</p> : null}
              </>
            )}
          </>
        );
      }}
    </ReportFrame>
  );
}

