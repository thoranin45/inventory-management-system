import { Suspense } from "react";

import { PayRunsView } from "@/components/payroll/pay-runs-view";
import { LoadingState } from "@/components/ui/states";
import { Msg } from "@/components/ui/msg";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.payRuns");

export default function Page() {
  return (
    <Suspense fallback={<LoadingState label={<Msg k="payroll.loading" />} />}>
      <PayRunsView />
    </Suspense>
  );
}
