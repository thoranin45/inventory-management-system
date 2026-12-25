import { Suspense } from "react";

import { ShiftsView } from "@/components/counter-shifts/shifts-view";
import { Msg } from "@/components/ui/msg";
import { LoadingState } from "@/components/ui/states";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.counterShifts");

export default function Page() {
  return (
    <Suspense fallback={<LoadingState label={<Msg k="counterShifts.loading" />} />}>
      <ShiftsView />
    </Suspense>
  );
}
