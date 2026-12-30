"use client";

import * as React from "react";
import { MessageCircle, Send } from "lucide-react";
import { toast } from "sonner";

import { Section } from "@/components/document-page/parts";
import { CopyValue } from "@/components/integrations/line-document";
import { errorOf, FormAlert, MessageStatus, type T } from "@/components/integrations/parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { chatApp } from "@/lib/api/schemas/chat-orders";
import type { LineNews, NewsKind, OrderNews } from "@/lib/api/schemas/line-orders";
import type { SalesOrderDetail } from "@/lib/api/schemas/sales";
import { isAdmin, type Role } from "@/lib/auth/permissions";
import { formatBusinessDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { useOrderNews, useSendOrderNews } from "@/lib/query/line-orders";

/**
 * What a customer who ordered in LINE or Messenger is told: what the order comes to, sent by a person, and the
 * parcel, sent by the shipment itself. Orders of other channels show nothing and ask nothing.
 */

const NAME: Record<NewsKind, MessageKey> = { total: "sales.lineTotal", shipped: "sales.lineShipped" };
const LATER: Record<NewsKind, MessageKey> = { total: "sales.lineTotalLater", shipped: "sales.lineShippedLater" };

/** Why nothing can be sent to this customer now, if so. */
export function whyNotSent(line: Pick<LineNews, "recipient" | "ready">): MessageKey | null {
  if (line.recipient === "NONE") return "sales.lineNobody";
  if (line.recipient === "BLOCKED") return "sales.lineBlocked";
  if (line.recipient === "LATE") return "sales.lineLate";
  return line.ready ? null : "sales.lineNotReady";
}

export function queuedText(t: T, mode: string, channel: string | null | undefined): string {
  return mode === "simulate" ? t("sales.lineQueuedSimulate", { app: chatApp(channel) }) : t("sales.lineQueued");
}

/** Until when Messenger takes any words; after that, only the ones Meta has approved. */
function Window({ until }: { until: string }) {
  const { t, locale } = useI18n();
  const [now] = React.useState(() => Date.now());
  const open = new Date(until).getTime() > now;
  return <p className="py-1 text-[13px] text-[var(--muted)]">{open ? t("sales.lineUntil", { time: formatBusinessDateTime(until, locale) }) : t("sales.lineApproved")}</p>;
}

/** Which one the page wants shown: the total, right after the order is confirmed. */
export function OrderLineSection({ order, role, telling, onTelling }: { order: SalesOrderDetail; role: Role; telling: NewsKind | null; onTelling: (kind: NewsKind | null) => void }) {
  const { t, locale } = useI18n();
  const ours = isAdmin(role) && (order.sales_channel === "LINE" || order.sales_channel === "FACEBOOK");
  const { data } = useOrderNews(order.id, ours);
  if (!ours || !data || data.chat_order_id === null) return null;
  const why = whyNotSent(data);
  const app = chatApp(data.channel);
  const shown = why ? undefined : data.news.find((n) => n.kind === telling && n.text !== null && !n.told);
  return (
    <Section title={t("sales.lineNews", { app })}>
      {why ? <p className="py-1 text-[13px] text-[var(--muted)]">{t(why, { app })}</p> : data.until ? <Window until={data.until} /> : null}
      <ul>
        {data.news.map((n) => {
          const last = n.sent[0];
          return (
            <li key={n.kind} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-[var(--border)] py-2 text-[13px]">
              <span className="font-medium">{t(NAME[n.kind])}</span>
              <span className="flex flex-wrap items-center gap-2">
                {last ? (
                  <>
                    <MessageStatus status={last.status} />
                    <span className="tnum text-[12px] text-[var(--muted)]">{formatBusinessDateTime(last.sent_at ?? last.created_at, locale)}</span>
                  </>
                ) : n.text === null ? (
                  <span className="text-[12px] text-[var(--muted)]">{t(LATER[n.kind])}</span>
                ) : null}
                {n.text !== null && !n.told && !why ? (
                  <Button size="sm" onClick={() => onTelling(n.kind)}>
                    <MessageCircle aria-hidden className="h-4 w-4" />
                    {t(last ? "sales.lineTellAgain" : "sales.lineTell")}
                  </Button>
                ) : null}
              </span>
              {last?.last_error ? <span className="w-full text-[12px] text-[var(--danger)]">{last.last_error}</span> : null}
            </li>
          );
        })}
      </ul>
      {data.url ? (
        <div className="flex flex-col pt-2 text-[12px]">
          <span className="text-[var(--muted)]">{t("sales.lineLink")}</span>
          <CopyValue value={data.url} label={t("sales.lineCopyLink")} />
        </div>
      ) : null}
      <Dialog open={!!shown} onOpenChange={(open) => (open ? undefined : onTelling(null))}>
        {shown ? <Preview key={shown.kind} orderId={order.id} news={shown} mode={data.mode} channel={data.channel} onClose={() => onTelling(null)} /> : null}
      </Dialog>
    </Section>
  );
}

function Preview({ orderId, news, mode, channel, onClose }: { orderId: number; news: OrderNews; mode: string; channel: LineNews["channel"]; onClose: () => void }) {
  const { t } = useI18n();
  const send = useSendOrderNews(orderId);
  const submit = () =>
    send.mutate(news.kind, {
      onSuccess: () => {
        toast.success(queuedText(t, mode, channel));
        onClose();
      },
    });
  return (
    <DialogContent title={t(NAME[news.kind])} description={t(mode === "simulate" ? "sales.linePreviewSimulate" : "sales.linePreview", { app: chatApp(channel) })} className="w-[min(480px,94vw)]">
      <pre className="whitespace-pre-wrap break-words rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface-sunken)] px-3 py-2 font-[inherit] text-[13px] leading-relaxed">
        {news.text}
      </pre>
      {news.buttons?.length ? <p className="mt-2 text-[12.5px] text-[var(--muted)]">{t("sales.lineButtons", { names: news.buttons.join(", ") })}</p> : null}
      <FormAlert error={send.isError ? errorOf(t, send.error) : null} />
      <div className="mt-2 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          {t("sales.lineNotNow")}
        </Button>
        <Button variant="primary" disabled={send.isPending} onClick={submit}>
          <Send aria-hidden className="h-4 w-4" />
          {send.isPending ? t("sales.lineSending") : t("sales.lineSend", { app: chatApp(channel) })}
        </Button>
      </div>
    </DialogContent>
  );
}
