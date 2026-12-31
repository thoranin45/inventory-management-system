import { Suspense } from "react";

import { VouchersView } from "@/components/payables/vouchers-view";
import { LoadingState } from "@/components/ui/states";
import { Msg } from "@/components/ui/msg";
import { pageMetadata } from "@/lib/i18n/server";
import { toOpenedDocument } from "@/lib/opened-document";

export const generateMetadata = () => pageMetadata("pageTitle.paymentVouchers");

export default async function Page(props: PageProps<"/payment-vouchers">) {
  await toOpenedDocument("/payment-vouchers", props.searchParams);
  return (
    <Suspense fallback={<LoadingState label={<Msg k="payables.loadingVouchers" />} />}>
      <VouchersView />
    </Suspense>
  );
}
