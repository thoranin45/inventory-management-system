"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import type { FiscalYear } from "@/lib/api/schemas/gl";
import { daysBetween, MAX_RANGE_DAYS, previousMonth } from "@/lib/api/schemas/accounting-pack";
import { isIsoDate } from "@/lib/business-date";
import { replaceQuery } from "@/lib/replace-query";

export const REPORT_TABS = ["profit", "balance", "trial", "ledger", "vat", "wht"] as const;
export type ReportTab = (typeof REPORT_TABS)[number];
/** Reports read from the ledger count one fiscal year at a time; the tax reports come from the documents. */
export const isTaxTab = (tab: ReportTab) => tab === "vat" || tab === "wht";

export interface Period {
  from: string;
  to: string;
}

export interface ReportParams extends Period {
  tab: ReportTab;
  account: number | null;
  page: number;
}

export type PresetKey = "month" | "lastMonth" | "year";

/** This month so far, last month, and this fiscal year so far (when there is one). */
export function presets(today: string, years: FiscalYear[]): { key: PresetKey; period: Period }[] {
  const [from, to] = previousMonth(today);
  const year = years.find((y) => y.start_date <= today && today <= y.end_date);
  return [
    { key: "month", period: { from: `${today.slice(0, 7)}-01`, to: today } },
    { key: "lastMonth", period: { from, to } },
    ...(year ? [{ key: "year" as const, period: { from: year.start_date, to: today } }] : []),
  ];
}

/** Why the period can't be reported on, or null. The server refuses the same periods. */
export function periodProblem({ from, to }: Period, tab: ReportTab, years: FiscalYear[]): "range" | "years" | null {
  const days = daysBetween(from, to);
  if (days < 0 || days >= MAX_RANGE_DAYS) return "range";
  return !isTaxTab(tab) && years.some((y) => y.start_date <= from && from <= y.end_date && y.end_date < to) ? "years" : null;
}

function parse(sp: URLSearchParams, today: string): ReportParams {
  const from = sp.get("from");
  const to = sp.get("to");
  const month = presets(today, [])[0].period;
  const whole = (name: string) => (/^[1-9]\d{0,8}$/.test(sp.get(name) ?? "") ? Number(sp.get(name)) : null);
  return {
    ...(isIsoDate(from) && isIsoDate(to) ? { from, to } : month),
    tab: REPORT_TABS.find((tab) => tab === sp.get("tab")) ?? "profit",
    account: whole("account"),
    page: whole("page") ?? 1,
  };
}

/** Period, tab and account live in the URL, so a report can be bookmarked and Back returns to it. */
export function useReportParams(today: string) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const params = React.useMemo(() => parse(new URLSearchParams(search), today), [search, today]);

  /** Changes the given params and goes back to page 1. `push` keeps the report being left in the browser's history. */
  const change = (patch: Partial<ReportParams>, { push = false } = {}) => {
    const next = new URLSearchParams(search);
    next.delete("page");
    for (const [key, value] of Object.entries(patch)) {
      if (value === null || (key === "page" && value === 1)) next.delete(key);
      else next.set(key, String(value));
    }
    if (push) router.push(`${pathname}?${next.toString()}`, { scroll: false });
    else replaceQuery(pathname, next);
  };
  return { params, change };
}
