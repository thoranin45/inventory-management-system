"use client";

import { StatusBadge } from "@/components/ui/status-badge";
import { CHAT_ORDER_TONE, type ChatOrderStatus } from "@/lib/api/schemas/chat-orders";
import { useT } from "@/lib/i18n/client";

export function ChatOrderStatusBadge({ status }: { status: ChatOrderStatus }) {
  const t = useT();
  return <StatusBadge tone={CHAT_ORDER_TONE[status]} label={t(`chatOrders.st_${status}`)} />;
}
