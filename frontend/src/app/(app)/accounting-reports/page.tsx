import { Suspense } from "react";

import { AccountingReportsView } from "@/components/gl/reports/accounting-reports-view";
import { Msg } from "@/components/ui/msg";
import { LoadingState } from "@/components/ui/states";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.accountingReports");

export default function AccountingReportsPage() {
  return (
    <Suspense fallback={<LoadingState label={<Msg k="pages.loadingAccountingReports" />} />}>
      <AccountingReportsView />
    </Suspense>
  );
}
