import { Suspense } from "react";

import { PayrollRatesView } from "@/components/payroll/rates-view";
import { LoadingState } from "@/components/ui/states";
import { Msg } from "@/components/ui/msg";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.payRates");

export default function Page() {
  return (
    <Suspense fallback={<LoadingState label={<Msg k="payroll.loading" />} />}>
      <PayrollRatesView />
    </Suspense>
  );
}
