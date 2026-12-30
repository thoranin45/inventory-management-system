import { accountApp, type ChatOrder } from "@/lib/api/schemas/chat-orders";
import { useT } from "@/lib/i18n/client";

/** What the sender calls themselves in LINE or on Facebook, beside the name they typed. */
export function LineName({ chat }: { chat: ChatOrder }) {
  const t = useT();
  const name = chat.line_name ?? chat.messenger_name;
  if (!name || name === chat.sender_name) return null;
  return <span className="text-[12px] text-[var(--muted)]">{t("chatOrders.lineName", { app: accountApp(chat.channel), name })}</span>;
}
