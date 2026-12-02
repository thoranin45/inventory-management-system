import { Suspense } from "react";

import { BillsView } from "@/components/payables/bills-view";
import { LoadingState } from "@/components/ui/states";
import { Msg } from "@/components/ui/msg";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.supplierBills");

export default function Page() {
  return (
    <Suspense fallback={<LoadingState label={<Msg k="payables.loadingBills" />} />}>
      <BillsView />
    </Suspense>
  );
}
