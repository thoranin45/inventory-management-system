"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";

import { useSession } from "@/components/session-provider";
import { FilterStrip } from "@/components/ui/filter-strip";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/states";
import { isAdmin } from "@/lib/auth/permissions";
import { useI18n } from "@/lib/i18n/client";
import { ChartOfAccounts } from "./chart-of-accounts";
import { FiscalYears } from "./fiscal-years";
import { PostingRules } from "./posting-rules";

const TABS = ["accounts", "years", "posting"];

/**
 * GL0-GL1: what the general ledger needs before anything can be posted: the
 * chart of accounts, the fiscal years, and which account each part of a
 * document goes to. `?tab=` picks the first tab shown.
 */
export function AccountingSetupView() {
  const { t } = useI18n();
  const { user } = useSession();
  const wanted = useSearchParams().get("tab") ?? "";
  const [tab, setTab] = React.useState(TABS.includes(wanted) ? wanted : "accounts");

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
          { key: "posting", label: t("gl.tabPosting") },
        ]}
      />
      {tab === "accounts" ? <ChartOfAccounts /> : null}
      {tab === "years" ? <FiscalYears /> : null}
      {tab === "posting" ? <PostingRules onGoToChart={() => setTab("accounts")} /> : null}
    </div>
  );
}
