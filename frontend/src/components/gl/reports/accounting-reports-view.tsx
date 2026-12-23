"use client";

import * as React from "react";
import { Download } from "lucide-react";

import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { DateRangeInput } from "@/components/ui/date-range-input";
import { FilterStrip } from "@/components/ui/filter-strip";
import { PageHeader } from "@/components/ui/page-header";
import { Banner, EmptyState } from "@/components/ui/states";
import type { JournalEntryDetail } from "@/lib/api/schemas/gl";
import { isAdmin } from "@/lib/auth/permissions";
import { businessToday } from "@/lib/business-date";
import { useI18n } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { useFiscalYears } from "@/lib/query/gl";
import { useReportExport } from "@/lib/query/reports";
import { JournalEntryDrawer } from "../journal-entry-drawer";
import { ManualEntryDrawer } from "../manual-entry-drawer";
import { LedgerTab } from "./ledger-tab";
import { periodProblem, presets, REPORT_TABS, useReportParams, type PresetKey, type ReportTab } from "./report-params";
import { BalanceSheetTab, ProfitAndLossTab, TrialBalanceTab } from "./statements";
import { VatTab, WhtTab } from "./tax-tabs";

const TAB_LABEL: Record<ReportTab, MessageKey> = {
  profit: "glReports.tabProfit",
  balance: "glReports.tabBalance",
  trial: "glReports.tabTrial",
  ledger: "glReports.tabLedger",
  vat: "glReports.tabVat",
  wht: "glReports.tabWht",
};
const PRESET_LABEL: Record<PresetKey, MessageKey> = {
  month: "glReports.presetMonth",
  lastMonth: "accountingPack.lastMonth",
  year: "glReports.presetYear",
};

/** GL3: the reports read from the ledger and the two tax reports, for one period (Admin only). */
export function AccountingReportsView() {
  const { t } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const today = React.useMemo(() => businessToday(), []);
  const { params, change } = useReportParams(today);
  const years = useFiscalYears({ enabled: admin }).data ?? [];
  const exporter = useReportExport();
  const [entryId, setEntryId] = React.useState<number | null>(null);
  const [draft, setDraft] = React.useState<JournalEntryDetail | null>(null);

  if (!admin) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("glReports.title")} />
        <EmptyState title={t("gl.adminsOnlyTitle")} message={t("glReports.adminsOnlyBody")} />
      </div>
    );
  }

  const { tab, from, to, account, page } = params;
  const period = { from, to };
  const problem = periodProblem(period, tab, years);
  const openAccount = (id: number) => change({ tab: "ledger", account: id }, { push: true });
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("glReports.title")}
        subtitle={t("glReports.subtitle")}
        actions={
          <Button
            variant="primary"
            // the workbook holds the reports of one fiscal year, whichever tab is open
            disabled={exporter.running || periodProblem(period, "trial", years) !== null}
            onClick={() => void exporter.run("/api/bff/gl/reports/export", { date_from: from, date_to: to })}
          >
            <Download aria-hidden className="h-4 w-4" />
            {t("glReports.export")}
          </Button>
        }
      />
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex w-[300px] max-w-full flex-col gap-1">
          <label htmlFor="report-range" className="text-[12px] font-semibold text-[var(--muted)]">
            {t("picker.dateRange")}
          </label>
          <DateRangeInput id="report-range" from={from} to={to} required onChange={(range) => change(range)} />
        </div>
        <div className="flex flex-wrap gap-2">
          {presets(today, years).map(({ key, period: preset }) => (
            <Button
              key={key}
              variant="secondary"
              aria-pressed={preset.from === from && preset.to === to}
              disabled={preset.from === from && preset.to === to}
              onClick={() => change(preset)}
            >
              {t(PRESET_LABEL[key])}
            </Button>
          ))}
        </div>
      </div>
      <FilterStrip
        ariaLabel={t("glReports.tabs")}
        value={tab}
        onChange={(key) => change({ tab: key as ReportTab })}
        options={REPORT_TABS.map((key) => ({ key, label: t(TAB_LABEL[key]) }))}
      />

      {problem ? (
        <Banner tone="warning" title={t(problem === "years" ? "glReports.oneYear" : "accountingPack.rangeTooLong")} />
      ) : (
        <div key={tab} className="wc-view-in flex flex-col gap-5">
          {tab === "profit" ? <ProfitAndLossTab period={period} onOpenAccount={openAccount} /> : null}
          {tab === "balance" ? <BalanceSheetTab period={period} onOpenAccount={openAccount} /> : null}
          {tab === "trial" ? <TrialBalanceTab period={period} onOpenAccount={openAccount} /> : null}
          {tab === "ledger" ? (
            <LedgerTab
              account={account}
              period={period}
              page={page}
              onAccount={(id) => change({ account: id })}
              onPage={(next) => change({ page: next })}
              onOpenEntry={setEntryId}
            />
          ) : null}
          {tab === "vat" ? <VatTab period={period} /> : null}
          {tab === "wht" ? <WhtTab period={period} /> : null}
        </div>
      )}
      <p className="text-[12px] text-[var(--muted)]">{t("glReports.notChecked")}</p>

      <JournalEntryDrawer
        id={entryId}
        onClose={() => setEntryId(null)}
        onOpen={setEntryId}
        onCopy={(entry) => {
          setEntryId(null);
          setDraft(entry);
        }}
      />
      <ManualEntryDrawer
        open={draft !== null}
        copy={draft}
        onClose={() => setDraft(null)}
        onPosted={(entry) => {
          setDraft(null);
          setEntryId(entry.id);
        }}
      />
    </div>
  );
}
