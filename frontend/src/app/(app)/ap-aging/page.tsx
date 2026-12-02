import { Suspense } from "react";

import { ApAgingView } from "@/components/payables/ap-aging-view";
import { LoadingState } from "@/components/ui/states";
import { Msg } from "@/components/ui/msg";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.apAging");

export default function Page() {
  return (
    <Suspense fallback={<LoadingState label={<Msg k="apAging.loading" />} />}>
      <ApAgingView />
    </Suspense>
  );
}
