import { Suspense } from "react";

import { AdjustmentsView } from "@/components/invoices/adjustments-view";
import { LoadingState } from "@/components/ui/states";
import { Msg } from "@/components/ui/msg";
import { pageMetadata } from "@/lib/i18n/server";
import { toOpenedDocument } from "@/lib/opened-document";

export const generateMetadata = () => pageMetadata("pageTitle.adjustments");

export default async function AdjustmentNotesPage(props: PageProps<"/adjustment-notes">) {
  await toOpenedDocument("/adjustment-notes", props.searchParams);
  return (
    <Suspense fallback={<LoadingState label={<Msg k="adjustments.loading" />} />}>
      <AdjustmentsView />
    </Suspense>
  );
}
