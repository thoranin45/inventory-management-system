import { Suspense } from "react";

import { QuotationsView } from "@/components/quotations/quotations-view";
import { LoadingState } from "@/components/ui/states";
import { Msg } from "@/components/ui/msg";
import { pageMetadata } from "@/lib/i18n/server";
import { toOpenedDocument } from "@/lib/opened-document";

export const generateMetadata = () => pageMetadata("pageTitle.quotations");

export default async function QuotationsPage(props: PageProps<"/quotations">) {
  await toOpenedDocument("/quotations", props.searchParams);
  return (
    <Suspense fallback={<LoadingState label={<Msg k="quotations.loading" />} />}>
      <QuotationsView />
    </Suspense>
  );
}
