import { Suspense } from "react";

import { Msg } from "@/components/ui/msg";
import { LoadingState } from "@/components/ui/states";
import { UsersView } from "@/components/users/users-view";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.users");

export default function UsersPage() {
  return (
    <Suspense fallback={<LoadingState label={<Msg k="pages.loadingUsers" />} />}>
      <UsersView />
    </Suspense>
  );
}
