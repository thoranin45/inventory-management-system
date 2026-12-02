import { Suspense } from "react";

import { GrossProfitView } from "@/components/costing/gross-profit-view";
import { LoadingState } from "@/components/ui/states";
import { Msg } from "@/components/ui/msg";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.grossProfit");

export default function Page() {
  return (
    <Suspense fallback={<LoadingState label={<Msg k="profit.loading" />} />}>
      <GrossProfitView />
    </Suspense>
  );
}
