import { Suspense } from "react";

import { NamesView } from "@/components/master-data/names-view";
import { Msg } from "@/components/ui/msg";
import { LoadingState } from "@/components/ui/states";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.units");

export default function UnitsPage() {
  return (
    <Suspense fallback={<LoadingState label={<Msg k="pages.loadingNames" />} />}>
      <NamesView kind="unit" />
    </Suspense>
  );
}
