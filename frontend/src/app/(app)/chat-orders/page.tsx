import { Suspense } from "react";

import { ChatOrdersView } from "@/components/chat-orders/chat-orders-view";
import { Msg } from "@/components/ui/msg";
import { LoadingState } from "@/components/ui/states";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.chatOrders");

export default function ChatOrdersPage() {
  return (
    <Suspense fallback={<LoadingState label={<Msg k="pages.loadingChatOrders" />} />}>
      <ChatOrdersView />
    </Suspense>
  );
}
