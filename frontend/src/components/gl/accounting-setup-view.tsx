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
import { OpeningBalances } from "./opening-balances";
import { PostingRules } from "./posting-rules";
import { QuickEntries } from "./quick-entries";

const TABS = ["accounts", "years", "posting", "opening", "everyday"];

/**
 * GL0-GL2: what the general ledger needs before anything can be posted: the
 * chart of accounts, the fiscal years (and closing them), which account each
 * part of a document goes to, the opening balances, and the plain-language list
 * of the Money page. `?tab=` picks the first tab shown.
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
          { key: "opening", label: t("gl.tabOpening") },
          { key: "everyday", label: t("money.setupTab") },
        ]}
      />
      {/* keyed: another tab's panel fades in */}
      <div key={tab} className="wc-view-in flex flex-col gap-5">
        {tab === "accounts" ? <ChartOfAccounts /> : null}
        {tab === "years" ? <FiscalYears /> : null}
        {tab === "posting" ? <PostingRules onGoToChart={() => setTab("accounts")} /> : null}
        {tab === "opening" ? <OpeningBalances onGoToPosting={() => setTab("posting")} /> : null}
        {tab === "everyday" ? <QuickEntries /> : null}
      </div>
    </div>
  );
}
