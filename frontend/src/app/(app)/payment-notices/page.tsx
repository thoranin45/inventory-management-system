import { Suspense } from "react";

import { PaymentNoticesView } from "@/components/payment-notices/payment-notices-view";
import { Msg } from "@/components/ui/msg";
import { LoadingState } from "@/components/ui/states";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.paymentNotices");

export default function PaymentNoticesPage() {
  return (
    <Suspense fallback={<LoadingState label={<Msg k="pages.loadingPaymentNotices" />} />}>
      <PaymentNoticesView />
    </Suspense>
  );
}
