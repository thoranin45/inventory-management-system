"use client";

import * as React from "react";

import { useSession } from "@/components/session-provider";
import { FilterStrip } from "@/components/ui/filter-strip";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/states";
import { isAdmin } from "@/lib/auth/permissions";
import { useI18n } from "@/lib/i18n/client";
import { ChartOfAccounts } from "./chart-of-accounts";
import { FiscalYears } from "./fiscal-years";

/**
 * GL0: what the general ledger needs before anything can be posted: the chart
 * of accounts and the fiscal years. Posting from documents comes with GL1.
 */
export function AccountingSetupView() {
  const { t } = useI18n();
  const { user } = useSession();
  const [tab, setTab] = React.useState("accounts");

  if (!isAdmin(user.role)) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("gl.title")} />
        <EmptyState title={t("gl.adminsOnlyTitle")} message={t("gl.adminsOnlyBody")} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("gl.title")} subtitle={t("gl.subtitle")} />
      <FilterStrip
        ariaLabel={t("gl.tabs")}
        value={tab}
        onChange={setTab}
        options={[
          { key: "accounts", label: t("gl.tabAccounts") },
          { key: "years", label: t("gl.tabYears") },
        ]}
      />
      {tab === "accounts" ? <ChartOfAccounts /> : <FiscalYears />}
    </div>
  );
}
