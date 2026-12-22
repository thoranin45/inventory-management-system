import { Suspense } from "react";

import { JournalView } from "@/components/gl/journal-view";
import { Msg } from "@/components/ui/msg";
import { LoadingState } from "@/components/ui/states";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.journal");

export default function JournalPage() {
  return (
    <Suspense fallback={<LoadingState label={<Msg k="pages.loadingJournal" />} />}>
      <JournalView />
    </Suspense>
  );
}
