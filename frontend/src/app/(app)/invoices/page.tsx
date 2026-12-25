import { Suspense } from "react";

import { InvoicesView } from "@/components/invoices/invoices-view";
import { LoadingState } from "@/components/ui/states";
import { Msg } from "@/components/ui/msg";
import { pageMetadata } from "@/lib/i18n/server";
import { toOpenedDocument } from "@/lib/opened-document";

export const generateMetadata = () => pageMetadata("pageTitle.invoices");

export default async function InvoicesPage(props: PageProps<"/invoices">) {
  await toOpenedDocument("/invoices", props.searchParams);
  return (
    <Suspense fallback={<LoadingState label={<Msg k="invoices.loading" />} />}>
      <InvoicesView />
    </Suspense>
  );
}
