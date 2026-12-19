import { Suspense } from "react";

import { IntegrationsView } from "@/components/integrations/integrations-view";
import { Msg } from "@/components/ui/msg";
import { LoadingState } from "@/components/ui/states";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.integrations");

export default function IntegrationsPage() {
  return (
    <Suspense fallback={<LoadingState label={<Msg k="pages.loadingIntegrations" />} />}>
      <IntegrationsView />
    </Suspense>
  );
}
