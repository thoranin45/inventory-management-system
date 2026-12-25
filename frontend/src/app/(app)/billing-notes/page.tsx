import { Suspense } from "react";

import { BillingView } from "@/components/payments/billing-view";
import { LoadingState } from "@/components/ui/states";
import { Msg } from "@/components/ui/msg";
import { pageMetadata } from "@/lib/i18n/server";
import { toOpenedDocument } from "@/lib/opened-document";

export const generateMetadata = () => pageMetadata("pageTitle.billing");

export default async function Page(props: PageProps<"/billing-notes">) {
  await toOpenedDocument("/billing-notes", props.searchParams);
  return (
    <Suspense fallback={<LoadingState label={<Msg k="billing.loading" />} />}>
      <BillingView />
    </Suspense>
  );
}
