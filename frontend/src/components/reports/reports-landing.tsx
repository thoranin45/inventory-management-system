"use client";

import * as React from "react";
import Link from "next/link";
import { BookOpenCheck, CalendarClock, Download, FileSpreadsheet, Hourglass, Loader2, RefreshCw, Scale, TrendingUp } from "lucide-react";

import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { useSession } from "@/components/session-provider";
import { REPORTS, REPORT_GROUPS } from "@/lib/reports/registry";
import { REPORT_EXPORTS, type ReportExport } from "@/lib/api/schemas/reports";
import { isAdmin } from "@/lib/auth/permissions";
import { businessToday } from "@/lib/business-date";
import { businessTimeOfDay } from "@/lib/dashboard-metrics";
import { formatMonthTitle } from "@/lib/date-text";
import { useAttentionSummary, useDashboardSummary } from "@/lib/query/hooks";
import { useApAging } from "@/lib/query/payables";
import { useArAging } from "@/lib/query/payments";
import { useReportExport } from "@/lib/query/reports";
import { useI18n, useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { REPORT_EXPORT_KEY, REPORT_GROUP_KEY, REPORT_PARAM_KEY, REPORT_TITLE_KEY } from "@/lib/reports/report-copy";
import { agingFigure, reportFigure, type FigureTone, type ReportFigure } from "./report-figures";

const TILE: Record<FigureTone, string> = {
  danger: "bg-[var(--danger-subtle)] text-[var(--danger)]",
  warning: "bg-[var(--warning-subtle)] text-[var(--warning)]",
  accent: "bg-[var(--accent-subtle)] text-[var(--accent)]",
  muted: "bg-[var(--surface-sunken)] text-[var(--muted)]",
};
const NUMBER: Record<FigureTone, string> = {
  danger: "text-[var(--danger)]",
  warning: "text-[var(--warning)]",
  accent: "text-[var(--foreground)]",
  muted: "text-[var(--faint)]",
};

function ReportCard({
  href,
  title,
  blurb,
  Icon,
  figure,
}: {
  href: string;
  title: string;
  blurb: string;
  Icon: React.ElementType;
  /** undefined = still loading; null = this report has no single figure */
  figure?: ReportFigure | null;
}) {
  const tone = figure?.tone ?? "muted";
  return (
    <Link
      href={href}
      className="group flex flex-col gap-3 rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-4 transition-[border-color,box-shadow,transform] hover:-translate-y-[1px] hover:border-[var(--accent)] hover:shadow-[var(--shadow-md)] focus-visible:outline-2 focus-visible:outline-[var(--focus)] motion-reduce:transition-none motion-reduce:hover:translate-y-0"
    >
      <span className="flex items-start gap-3">
        <span aria-hidden className={cn("grid h-8 w-8 flex-none place-items-center rounded-[var(--r-sm)]", TILE[tone])}>
          <Icon className="h-4 w-4" />
        </span>
        <span className="flex min-w-0 flex-col gap-1">
          <span className="text-[13.5px] font-semibold">{title}</span>
          <span className="text-[12px] leading-[1.45] text-[var(--faint)]">{blurb}</span>
        </span>
      </span>
      {figure === undefined ? (
        <span aria-hidden className="h-6 w-24 animate-pulse rounded-[var(--r-sm)] bg-[var(--surface-sunken)] motion-reduce:animate-none" />
      ) : figure ? (
        <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1" data-testid="report-figure">
          <span className={cn("tnum text-[20px] font-semibold leading-none", NUMBER[tone])}>{figure.value}</span>
          {figure.unit ? <span className="text-[12px] text-[var(--muted)]">{figure.unit}</span> : null}
          {figure.chip ? (
            <span className={cn("ml-auto rounded-full px-2 py-[2px] text-[11.5px] font-semibold", TILE[tone])}>{figure.chip}</span>
          ) : null}
        </span>
      ) : null}
    </Link>
  );
}

function ExportCard({ ex }: { ex: ReportExport }) {
  const t = useT();
  const { running, run } = useReportExport();
  const title = t(REPORT_EXPORT_KEY[ex.key].title);
  const [params, setParams] = React.useState<Record<string, string>>(
    Object.fromEntries((ex.params ?? []).map((p) => [p.name, p.default])),
  );
  return (
    <div className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <span className="flex items-center gap-2">
        <FileSpreadsheet aria-hidden className="h-4 w-4 text-[var(--muted)]" />
        <span className="text-[13.5px] font-semibold">{title}</span>
      </span>
      <span className="text-[12px] leading-[1.45] text-[var(--faint)]">{t(REPORT_EXPORT_KEY[ex.key].description)}</span>
      {ex.params?.length ? (
        <div className="mt-1 flex flex-wrap gap-2">
          {ex.params.map((p) => (
            <label key={p.name} className="flex items-center gap-1 text-[11px] text-[var(--muted)]">
              {t(REPORT_PARAM_KEY[p.name])}
              <input
                inputMode={p.kind === "int" ? "numeric" : "decimal"}
                aria-label={t("reports.paramAria", { title, label: t(REPORT_PARAM_KEY[p.name]) })}
                className="h-8 w-20 rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[12px] tabular-nums outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]"
                value={params[p.name] ?? ""}
                onChange={(e) => {
                  const v = e.currentTarget.value;
                  setParams((s) => ({ ...s, [p.name]: v }));
                }}
              />
            </label>
          ))}
        </div>
      ) : null}
      <Button
        variant="secondary"
        className="mt-1 self-start"
        disabled={running}
        onClick={() => run(ex.path, ex.params?.length ? params : undefined)}
      >
        {running ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <Download aria-hidden className="h-4 w-4" />}
        {running ? t("reports.preparing") : t("reports.downloadXlsx")}
      </Button>
    </div>
  );
}

export function ReportsLanding() {
  const { t, locale } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  // the same cached queries the dashboard uses: no extra load on the API
  const summary = useDashboardSummary();
  const attention = useAttentionSummary();
  const today = businessToday();
  const ar = useArAging(today, admin);
  const ap = useApAging(today, admin);
  const live = !summary.isError && !attention.isError;
  const figureFor = (slug: string): ReportFigure | null | undefined => {
    if (slug === "movements") return reportFigure(slug, t, undefined, undefined);
    if (!live) return null; // the card still links to the report; no stale or guessed number
    if (!summary.data || !attention.data) return undefined;
    return reportFigure(slug, t, summary.data, attention.data);
  };
  const updated = summary.data ? businessTimeOfDay(summary.data.generated_at) : null;
  const refresh = () => {
    void summary.refetch();
    void attention.refetch();
    if (admin) {
      void ar.refetch();
      void ap.refetch();
    }
  };
  // the accounting pack's latest closed month: the month before this one
  const y = +today.slice(0, 4);
  const m = +today.slice(5, 7);
  const lastMonth = m === 1 ? formatMonthTitle(y - 1, 12, locale) : formatMonthTitle(y, m - 1, locale);
  const fetching = summary.isFetching || attention.isFetching;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("reports.title")}
        subtitle={updated && updated !== "—" ? t("reports.liveSubtitle", { time: updated }) : t("reports.landingSubtitle")}
        actions={
          <Button variant="secondary" onClick={refresh} disabled={fetching}>
            <RefreshCw aria-hidden className={cn("h-4 w-4", fetching && "animate-spin motion-reduce:animate-none")} />
            {t("reports.refresh")}
          </Button>
        }
      />

      {REPORT_GROUPS.map((group) => (
        <section key={group} className="flex flex-col gap-2">
          <h2 className="wc-section-label">{t(REPORT_GROUP_KEY[group])}</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {REPORTS.filter((r) => r.group === group).map((r) => (
              <ReportCard
                key={r.slug}
                href={`/reports/${r.slug}`}
                title={REPORT_TITLE_KEY[r.slug] ? t(REPORT_TITLE_KEY[r.slug].title) : r.title}
                blurb={REPORT_TITLE_KEY[r.slug] ? t(REPORT_TITLE_KEY[r.slug].blurb) : r.blurb}
                Icon={r.icon}
                figure={figureFor(r.slug)}
              />
            ))}
          </div>
        </section>
      ))}

      {admin ? (
        <section className="flex flex-col gap-2">
          <h2 className="wc-section-label flex items-center gap-2">
            {t("reports.groupFinance")}
            <span className="rounded-full bg-[var(--surface-sunken)] px-2 py-[1px] text-[10.5px] font-semibold normal-case tracking-normal text-[var(--muted)]">
              {t("reports.adminOnly")}
            </span>
          </h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <ReportCard
              href="/ar-aging"
              title={t("nav.arAging")}
              blurb={t("reports.finArBlurb")}
              Icon={Hourglass}
              figure={ar.isError ? null : ar.data ? agingFigure(ar.data.totals, t("reports.unitReceivable"), t) : undefined}
            />
            <ReportCard
              href="/ap-aging"
              title={t("nav.apAging")}
              blurb={t("reports.finApBlurb")}
              Icon={CalendarClock}
              figure={ap.isError ? null : ap.data ? agingFigure(ap.data.totals, t("reports.unitPayable"), t) : undefined}
            />
            <ReportCard
              href="/gross-profit"
              title={t("nav.grossProfit")}
              blurb={t("reports.finGpBlurb")}
              Icon={TrendingUp}
              figure={{ value: t("reports.pickRange"), unit: "", tone: "muted" }}
            />
            <ReportCard
              href="/accounting-reports"
              title={t("nav.accountingReports")}
              blurb={t("reports.finGlBlurb")}
              Icon={Scale}
              figure={{ value: t("reports.pickRange"), unit: "", tone: "muted" }}
            />
            <ReportCard
              href="/accounting-pack"
              title={t("nav.accountingPack")}
              blurb={t("reports.finPackBlurb")}
              Icon={BookOpenCheck}
              figure={{ value: lastMonth, unit: t("reports.unitLastClosed"), tone: "accent" }}
            />
          </div>
        </section>
      ) : null}

      <section className="flex flex-col gap-2">
        <h2 className="wc-section-label">{t("reports.exports")}</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {REPORT_EXPORTS.map((ex) => (
            <ExportCard key={ex.key} ex={ex} />
          ))}
        </div>
      </section>
    </div>
  );
}
