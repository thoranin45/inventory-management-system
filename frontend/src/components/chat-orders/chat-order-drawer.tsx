"use client";

import * as React from "react";
import { MessageSquareText, Undo2, X } from "lucide-react";
import { toast } from "sonner";

import { OrderForm } from "@/components/sales/sales-order-form";
import { ChannelChip } from "@/components/sales/ship-to-fields";
import { Card as Section, Row } from "@/components/document-page/parts";
import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { isApiError } from "@/lib/api/errors";
import { chatText, type ChatOrder, type ChatOrderDetail } from "@/lib/api/schemas/chat-orders";
import type { SalesMutationResult } from "@/lib/api/schemas/sales";
import { formatBusinessDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useChatOrder, useSetChatOrderAside } from "@/lib/query/chat-orders";
import { ShortStockButton } from "./short-stock";
import { LineName } from "./line-name";
import { ChatOrderStatusBadge } from "./status-badge";

type OpenOrder = (order: SalesMutationResult) => void;

/** What the customer wrote, and who they are as far as the chat tells. */
function Message({ chat, action }: { chat: ChatOrder; action?: React.ReactNode }) {
  const { t, locale } = useI18n();
  return (
    <>
      <section aria-label={t("chatOrders.message")} className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface-sunken)] p-3">
        <div className="mb-2 flex flex-wrap items-center gap-2 text-[12px] text-[var(--muted)]">
          <MessageSquareText aria-hidden className="h-4 w-4 flex-none" />
          <span className="text-[13px] font-semibold text-[var(--foreground)]">{chat.sender_name ?? t("chatOrders.noName")}</span>
          <ChannelChip channel={chat.channel} />
          <LineName chat={chat} />
          <span className="tnum">{formatBusinessDateTime(chat.received_at, locale)}</span>
          {action ? <span className="ml-auto">{action}</span> : null}
        </div>
        <p className="whitespace-pre-line break-words text-[14px]">{chatText(chat)}</p>
      </section>
      {chat.phone || chat.address || chat.note ? (
        <Section title={t("chatOrders.contact")}>
          {chat.phone ? <Row label={t("sales.personPhone")}>{chat.phone}</Row> : null}
          {chat.address ? <Row label={t("sales.personAddress")}>{chat.address}</Row> : null}
          {chat.note ? <Row label={t("chatOrders.note")}>{chat.note}</Row> : null}
        </Section>
      ) : null}
    </>
  );
}

function Handled({ chat, onOpenOrder }: { chat: ChatOrderDetail; onOpenOrder: OpenOrder }) {
  const { t, locale } = useI18n();
  const { sales_order_id: id, so_number, sales_order_status: status } = chat;
  return (
    <Section title={t("chatOrders.outcome")}>
      <Row label={t("chatOrders.colStatus")}>
        <ChatOrderStatusBadge status={chat.status} />
      </Row>
      {id && status ? (
        <Row label={t("chatOrders.salesOrder")}>
          <Button size="sm" onClick={() => onOpenOrder({ sales_order_id: id, so_number: so_number ?? null, status })}>
            <span className="mono">{so_number}</span>
          </Button>
        </Row>
      ) : null}
      <Row label={t("chatOrders.handledBy")}>
        {chat.handled_by ?? "—"} · <span className="tnum">{chat.handled_at ? formatBusinessDateTime(chat.handled_at, locale) : "—"}</span>
      </Row>
    </Section>
  );
}

function Body({ id, onClose, onOpenOrder }: { id: number; onClose: () => void; onOpenOrder: OpenOrder }) {
  const { t } = useI18n();
  const { data: chat, error, refetch } = useChatOrder(id);
  const aside = useSetChatOrderAside();
  if (error && !chat) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!chat) return <LoadingState />;

  const move = async (to: "dismiss" | "reopen") => {
    try {
      await aside.mutateAsync({ id, to });
      toast.success(t(to === "dismiss" ? "chatOrders.dismissed" : "chatOrders.reopened"));
      if (to === "dismiss") onClose();
    } catch (failure) {
      const known = isApiError(failure) && failure.message === "Someone has already handled this chat order";
      toast.error(known ? t("chatOrders.errHandled") : isApiError(failure) ? failure.userMessage : t("common.somethingWrong"));
    }
  };
  const button = {
    NEW: (
      <Button size="sm" variant="ghost" disabled={aside.isPending} onClick={() => void move("dismiss")}>
        <X aria-hidden className="h-4 w-4" />
        {t("chatOrders.dismiss")}
      </Button>
    ),
    DISMISSED: (
      <Button size="sm" disabled={aside.isPending} onClick={() => void move("reopen")}>
        <Undo2 aria-hidden className="h-4 w-4" />
        {t("chatOrders.reopen")}
      </Button>
    ),
    ORDERED: null,
  }[chat.status];

  return (
    <div className="grid items-start gap-5 @min-[860px]:grid-cols-[minmax(0,3fr)_minmax(0,7fr)]">
      {/* the message stays in sight while the order under it is checked */}
      <div className="flex min-w-0 flex-col gap-4 @min-[860px]:sticky @min-[860px]:top-0">
        <Message chat={chat} action={button} />
        {chat.status === "NEW" ? <ShortStockButton chat={chat} /> : null}
      </div>
      <div className="@container min-w-0">
        {chat.status === "NEW" ? (
          <>
            <p className="mb-3 text-[13px] text-[var(--muted)]">{t(chat.guesses.length ? "chatOrders.checkNote" : "chatOrders.typeNote")}</p>
            <OrderForm source={{ mode: "chat", chat }} onClose={onClose} onSaved={onOpenOrder} />
          </>
        ) : (
          <Handled chat={chat} onOpenOrder={onOpenOrder} />
        )}
      </div>
    </div>
  );
}

/** One chat order: the message, and beside it the sales order it becomes, already filled in where it was clear. */
export function ChatOrderDrawer({ id, open, onOpenChange, onOpenOrder }: { id: number | null; open: boolean; onOpenChange: (v: boolean) => void; onOpenOrder: OpenOrder }) {
  const { t } = useI18n();
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent title={t("chatOrders.drawerTitle", { id: id ?? "" })}>
        {id !== null ? <Body key={id} id={id} onClose={() => onOpenChange(false)} onOpenOrder={onOpenOrder} /> : null}
      </DrawerContent>
    </Drawer>
  );
}
