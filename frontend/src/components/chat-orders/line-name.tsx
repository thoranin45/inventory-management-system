import type { ChatOrder } from "@/lib/api/schemas/chat-orders";
import { useT } from "@/lib/i18n/client";

/** What the sender calls themselves in LINE, beside the name they typed. */
export function LineName({ chat }: { chat: ChatOrder }) {
  const t = useT();
  if (!chat.line_name || chat.line_name === chat.sender_name) return null;
  return <span className="text-[12px] text-[var(--muted)]">{t("chatOrders.lineName", { name: chat.line_name })}</span>;
}
