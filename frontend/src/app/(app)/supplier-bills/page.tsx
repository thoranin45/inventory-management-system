import { Suspense } from "react";

import { BillsView } from "@/components/payables/bills-view";
import { LoadingState } from "@/components/ui/states";
import { Msg } from "@/components/ui/msg";
import { pageMetadata } from "@/lib/i18n/server";
import { toOpenedDocument } from "@/lib/opened-document";

export const generateMetadata = () => pageMetadata("pageTitle.supplierBills");

export default async function Page(props: PageProps<"/supplier-bills">) {
  await toOpenedDocument("/supplier-bills", props.searchParams);
  return (
    <Suspense fallback={<LoadingState label={<Msg k="payables.loadingBills" />} />}>
      <BillsView />
    </Suspense>
  );
}
