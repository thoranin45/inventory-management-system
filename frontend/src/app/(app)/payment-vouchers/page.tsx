import { Suspense } from "react";

import { VouchersView } from "@/components/payables/vouchers-view";
import { LoadingState } from "@/components/ui/states";
import { Msg } from "@/components/ui/msg";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.paymentVouchers");

export default function Page() {
  return (
    <Suspense fallback={<LoadingState label={<Msg k="payables.loadingVouchers" />} />}>
      <VouchersView />
    </Suspense>
  );
}
