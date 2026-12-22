"use client";

import { PageHeader } from "@/components/ui/page-header";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { StockFlow } from "@/components/stock/stock-flow";
import { useSession } from "@/components/session-provider";
import { isAdmin } from "@/lib/auth/permissions";
import { businessToday } from "@/lib/business-date";
import { greetingPart } from "@/lib/dashboard-metrics";
import { formatDateLong } from "@/lib/date-text";
import { DAILY_IN_OUT_DAYS, useDashboardSummary } from "@/lib/query/hooks";
import { useI18n } from "@/lib/i18n/client";
import { ExpiryHorizon } from "./expiry-horizon";
import { FinanceStrip } from "./finance-strip";
import { InventoryCondition } from "./inventory-condition";
import { KpiZone } from "./kpi-zone";
import { DashboardActions, PhoneQuickActions, useDashboardRefresh } from "./quick-actions";
import { RecentActivity } from "./recent-activity";
import { SalesToday } from "./sales-today";

export function DashboardView() {
  const summary = useDashboardSummary();
  const { t, locale } = useI18n();
  const { user } = useSession();
  const refresh = useDashboardRefresh();

  const admin = isAdmin(user.role);
  // UI pack 3 (board 6): a greeting on the business clock and the date in words
  const subtitle = t("dashboard.greetSubtitle", {
    date: formatDateLong(summary.data?.as_of_date ?? businessToday(), locale),
  });
  const greeting = t(`dashboard.greet_${greetingPart()}`, { name: user.username ?? "" });

  return (
    <div className="wc-dash">
      <PageHeader
        title={
          <>
            <span className="sr-only">{t("dashboard.title")} ·</span> {greeting}
          </>
        }
        subtitle={subtitle}
        actions={
          <DashboardActions
            admin={admin}
            generatedAt={summary.data?.generated_at}
            refreshing={summary.isFetching}
            onRefresh={refresh}
          />
        }
      />
      <PhoneQuickActions />

      {/* Each tile loads on its own, so the strip shows even while the summary is still loading. */}
      <KpiZone />
      {admin ? <FinanceStrip /> : null}

      {/* UI pack 3c (board 17): three cards in a row, then the stock chart and recent activity at full width; the page scrolls. */}
      {summary.isLoading ? (
        <DashboardSkeleton />
      ) : summary.isError ? (
        <ErrorState error={summary.error} onRetry={() => void summary.refetch()} />
      ) : summary.data ? (
        <div className="wc-dash-cards">
          <SalesToday data={summary.data} />
          <ExpiryHorizon />
          <InventoryCondition data={summary.data} />
        </div>
      ) : null}
      <Panel>
        <PanelHead title={t("stockFlow.title", { n: DAILY_IN_OUT_DAYS })} />
        <PanelBody>
          <StockFlow />
        </PanelBody>
      </Panel>
      <RecentActivity />
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="wc-dash-cards" aria-hidden>
      <Skeleton className="h-[280px]" />
      <Skeleton className="h-[280px]" />
      <Skeleton className="h-[280px]" />
    </div>
  );
}
