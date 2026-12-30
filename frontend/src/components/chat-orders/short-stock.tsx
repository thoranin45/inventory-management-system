"use client";

import * as React from "react";
import { PackageX, Send } from "lucide-react";
import { toast } from "sonner";

import { errorOf, FormAlert, MessageStatus } from "@/components/integrations/parts";
import { detailInputCls } from "@/components/sales/order-details";
import { queuedText, whyNotSent } from "@/components/sales/order-line";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { chatApp, type ChatOrder } from "@/lib/api/schemas/chat-orders";
import type { ShortNews } from "@/lib/api/schemas/line-orders";
import { formatBusinessDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useSendShort, useShortNews } from "@/lib/query/line-orders";
import { cn } from "@/lib/utils";

/** "Not enough of this": asks the customer in their chat what to do. They answer in the chat; the order stays as it is. */
export function ShortStockButton({ chat }: { chat: ChatOrder }) {
  const { t } = useI18n();
  const [open, setOpen] = React.useState(false);
  if (chat.status !== "NEW" || chat.channel === "OTHER" || chat.lines.length === 0) return null;
  return (
    <>
      <Button size="sm" className="self-start" onClick={() => setOpen(true)}>
        <PackageX aria-hidden className="h-4 w-4" />
        {t("chatOrders.short")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        {open ? <ShortStockDialog chat={chat} onClose={() => setOpen(false)} /> : null}
      </Dialog>
    </>
  );
}

function ShortStockDialog({ chat, onClose }: { chat: ChatOrder; onClose: () => void }) {
  const { t } = useI18n();
  const { data, error, refetch } = useShortNews(chat.id);
  const why = data && whyNotSent(data);
  return (
    <DialogContent title={t("chatOrders.shortTitle", { app: chatApp(chat.channel) })} description={t("chatOrders.shortBody")} className="w-[min(560px,94vw)]">
      {data ? why ? <p className="text-[13px] text-[var(--muted)]">{t(why, { app: chatApp(data.channel) })}</p> : <Form chat={chat} mode={data.mode} onClose={onClose} /> : error ? <ErrorState error={error} onRetry={() => void refetch()} /> : <LoadingState />}
      {data ? <Asked sent={data.sent} /> : null}
    </DialogContent>
  );
}

function Form({ chat, mode, onClose }: { chat: ChatOrder; mode: string; onClose: () => void }) {
  const { t } = useI18n();
  const send = useSendShort(chat.id);
  /** by the line's place in the order: what was typed as left */
  const [short, setShort] = React.useState<Record<number, string>>({});
  const picked = Object.entries(short).map(([position, left]) => ({ position: Number(position), left: left.trim() }));
  const wrong = (left: string) => left.trim() !== "" && !/^\d{1,9}(\.\d{1,3})?$/.test(left.trim());
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    send.mutate(
      picked.map(({ position, left }) => (left ? { position, left } : { position })),
      {
        onSuccess: () => {
          toast.success(queuedText(t, mode, chat.channel));
          onClose();
        },
      },
    );
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
      <ul className="flex flex-col">
        {chat.lines.map((line, n) => {
          const on = n in short;
          const ordered = [line.quantity, line.unit].filter(Boolean).join(" ");
          return (
            <li key={n} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--border)] py-2 text-[13px]">
              <label className="flex min-h-9 min-w-0 flex-1 items-center gap-2">
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() =>
                    setShort((all) => {
                      const { [n]: was, ...rest } = all;
                      return was === undefined ? { ...all, [n]: "" } : rest;
                    })
                  }
                />
                <span className="min-w-0 break-words">
                  {line.text}
                  {ordered ? <span className="text-[var(--muted)]"> · {t("chatOrders.shortOrdered", { quantity: ordered })}</span> : null}
                </span>
              </label>
              {on ? (
                <label className="flex items-center gap-2">
                  <span className="text-[12px] text-[var(--muted)]">{t("chatOrders.shortLeft")}</span>
                  <input
                    inputMode="decimal"
                    autoComplete="off"
                    aria-label={t("chatOrders.shortLeftOf", { name: line.text })}
                    aria-invalid={wrong(short[n])}
                    placeholder={t("chatOrders.shortUnknown")}
                    className={cn(detailInputCls, "w-[110px]", wrong(short[n]) && "border-[var(--danger)]")}
                    value={short[n]}
                    onChange={(e) => {
                      const { value } = e.currentTarget;
                      setShort((all) => ({ ...all, [n]: value }));
                    }}
                  />
                </label>
              ) : null}
            </li>
          );
        })}
      </ul>
      <p className="text-[12px] text-[var(--muted)]">{mode === "simulate" ? t("chatOrders.shortNoteSimulate", { app: chatApp(chat.channel) }) : t("chatOrders.shortNote")}</p>
      <FormAlert error={send.isError ? errorOf(t, send.error) : null} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>
          {t("orders.cancel")}
        </Button>
        <Button type="submit" variant="primary" disabled={send.isPending || picked.length === 0 || picked.some((p) => wrong(p.left))}>
          <Send aria-hidden className="h-4 w-4" />
          {send.isPending ? t("sales.lineSending") : t("sales.lineSend", { app: chatApp(chat.channel) })}
        </Button>
      </div>
    </form>
  );
}

function Asked({ sent }: { sent: ShortNews["sent"] }) {
  const { t, locale } = useI18n();
  if (!sent.length) return null;
  return (
    <section aria-label={t("chatOrders.shortAsked")} className="mt-3 flex flex-col gap-2 border-t border-[var(--border)] pt-3 text-[12.5px]">
      <h3 className="text-[12px] font-semibold text-[var(--muted)]">{t("chatOrders.shortAsked")}</h3>
      {sent.map((m) => (
        <div key={m.id} className="flex flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <MessageStatus status={m.status} />
            <span className="tnum text-[var(--muted)]">{formatBusinessDateTime(m.sent_at ?? m.created_at, locale)}</span>
          </span>
          <p className="whitespace-pre-line break-words">{m.text}</p>
          {m.last_error ? <span className="text-[12px] text-[var(--danger)]">{m.last_error}</span> : null}
        </div>
      ))}
    </section>
  );
}
