import { Suspense } from "react";

import { AccountingSetupView } from "@/components/gl/accounting-setup-view";
import { Msg } from "@/components/ui/msg";
import { LoadingState } from "@/components/ui/states";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.accountingSetup");

export default function AccountingSetupPage() {
  return (
    <Suspense fallback={<LoadingState label={<Msg k="pages.loadingAccountingSetup" />} />}>
      <AccountingSetupView />
    </Suspense>
  );
}
