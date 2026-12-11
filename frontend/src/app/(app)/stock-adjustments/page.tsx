import { Suspense } from "react";

import { StockAdjustmentRequestList } from "@/components/stock-adjustments/request-list";
import { LoadingState } from "@/components/ui/states";
import { Msg } from "@/components/ui/msg";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.adjust");

/** Stock adjustment requests and the approvals queue on one page (UI pack 3). */
export default function StockAdjustmentsPage() {
  return (
    <Suspense fallback={<LoadingState label={<Msg k="pages.loadingRequests" />} />}>
      <StockAdjustmentRequestList />
    </Suspense>
  );
}
