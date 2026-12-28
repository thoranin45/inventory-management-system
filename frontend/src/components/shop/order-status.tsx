"use client";

import * as React from "react";
import { Check, CircleX } from "lucide-react";
import { useQuery } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import { isApiError } from "@/lib/api/errors";
import { orderStatusEnvelope, type OrderStatus, type Stage } from "@/lib/api/schemas/shop";
import { isZero } from "@/lib/decimal";
import { formatMoney } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { cn } from "@/lib/utils";
import { BigButton, Card, CopyButton, PayState, Top, useOrderDate } from "./parts";

/** What the customer reads at each stage. Someone who comes for the goods gets them handed over, not sent. */
const WORDS: Record<Stage, { title: MessageKey; hint: MessageKey; pickup?: { title: MessageKey; hint: MessageKey } }> = {
  RECEIVED: { title: "shop.stReceived", hint: "shop.stReceivedHint" },
  PREPARING: { title: "shop.stPreparing", hint: "shop.stPreparingHint" },
  READY: { title: "shop.stReady", hint: "shop.stReadyHint", pickup: { title: "shop.stReadyPickup", hint: "shop.stReadyPickupHint" } },
  SENT: { title: "shop.stSent", hint: "shop.stSentHint", pickup: { title: "shop.stPicked", hint: "shop.stPickedHint" } },
  CANCELLED: { title: "shop.stCancelled", hint: "shop.stCancelledHint" },
};
const PATH: Stage[] = ["RECEIVED", "PREPARING", "READY", "SENT"];

export const stageWords = (stage: Stage, pickup: boolean) => (pickup && WORDS[stage].pickup) || WORDS[stage];

export function StageBadge({ stage, pickup }: { stage: Stage; pickup: boolean }) {
  const t = useT();
  const color = { RECEIVED: "warning", CANCELLED: "danger" }[stage as string];
  return (
    <span
      className={cn("rounded-full px-3 py-1 text-[14px] font-semibold", !color && "bg-[var(--accent-subtle)] text-[var(--accent)]")}
      style={color ? { background: `var(--${color}-subtle)`, color: `var(--${color})` } : undefined}
    >
      {t(stageWords(stage, pickup).title)}
    </span>
  );
}

function Steps({ order }: { order: OrderStatus }) {
  const t = useT();
  const at = PATH.indexOf(order.stage);
  return (
    <ol className="flex flex-col">
      {PATH.map((stage, n) => {
        const done = n < at || order.stage === "SENT";
        const now = n === at && !done;
        return (
          <li key={stage} aria-current={n === at ? "step" : undefined} className={cn("flex gap-3", n > at && "text-[var(--muted)]")}>
            <span className="flex flex-col items-center">
              <span
                className={cn(
                  "grid h-7 w-7 flex-none place-items-center rounded-full border-2",
                  done || now ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-fg)]" : "border-[var(--border-strong)]",
                )}
              >
                {done ? <Check aria-hidden className="h-4 w-4" strokeWidth={3} /> : now ? <span aria-hidden className="h-[10px] w-[10px] rounded-full bg-current" /> : null}
              </span>
              {n < PATH.length - 1 ? <span aria-hidden className={cn("min-h-5 w-[2px] flex-1", n < at ? "bg-[var(--primary)]" : "bg-[var(--border)]")} /> : null}
            </span>
            <span className={cn("pb-4 leading-7", n === at && "font-semibold")}>
              {t(stage === "RECEIVED" ? "shop.stepOrdered" : stageWords(stage, order.pickup).title)}
              {done ? <span className="sr-only"> ({t("shop.stepDone")})</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Parcel({ carrier, number }: { carrier: string | null; number: string | null }) {
  const t = useT();
  if (!carrier && !number) return null;
  return (
    <Card label={t("shop.parcel")}>
      {carrier ? <Line name={t("shop.carrier")}>{carrier}</Line> : null}
      {number ? (
        <div className="flex items-center justify-between gap-3">
          <span className="min-w-0">
            <span className="block text-[14px] text-[var(--muted)]">{t("shop.trackingNumber")}</span>
            <span className="mono block select-all break-all text-[18px] font-semibold">{number}</span>
          </span>
          <CopyButton text={number} />
        </div>
      ) : null}
    </Card>
  );
}

function Line({ name, strong, children }: { name: string; strong?: boolean; children: React.ReactNode }) {
  return (
    <div className={cn("flex justify-between gap-3", strong && "text-[18px] font-semibold")}>
      <span>{name}</span>
      <span className="tnum flex-none text-right">{children}</span>
    </div>
  );
}

function Payment({ order, onPay }: { order: OrderStatus; onPay: () => void }) {
  const t = useT();
  const { payment } = order;
  if (!payment || order.stage === "CANCELLED") return null;
  return (
    <Card label={t("shop.pay")} heading>
      {payment.state === "PAID" ? (
        <p>{t("shop.payPaid")}</p>
      ) : (
        <>
          <Line name={t("shop.payLeft")} strong>
            {formatMoney(payment.left)}
          </Line>
          <PayState {...payment} />
          <BigButton quiet={payment.state === "CHECKING"} onClick={onPay}>
            {t(payment.state === "CHECKING" ? "shop.payAgain" : "shop.payThis")}
          </BigButton>
        </>
      )}
    </Card>
  );
}

function Order({ order, onPay }: { order: OrderStatus; onPay: () => void }) {
  const t = useT();
  const date = useOrderDate();
  const { title, hint } = stageWords(order.stage, order.pickup);
  const { amounts } = order;
  return (
    <>
      <Card label={t("shop.status")}>
        <p className="text-[14px] text-[var(--muted)]">
          {t("shop.orderNo", { id: order.id })}
          {order.so_number ? ` · ${order.so_number}` : ""} · {date(order.received_at)}
        </p>
        <h2 className="flex items-center gap-2 text-[22px] font-semibold">
          {order.stage === "CANCELLED" ? <CircleX aria-hidden className="h-6 w-6 text-[var(--danger)]" /> : null}
          {t(title)}
        </h2>
        <p className="mb-2">{t(hint)}</p>
        {order.stage === "CANCELLED" ? null : <Steps order={order} />}
      </Card>
      <Payment order={order} onPay={onPay} />
      <Parcel carrier={order.carrier} number={order.tracking_number} />
      {order.lines.length ? (
        <Card label={t(amounts ? "shop.goods" : "shop.asked")} heading>
          <ul className="flex flex-col gap-2">
            {order.lines.map((l, n) => (
              <li key={n} className="flex justify-between gap-3">
                <span className="min-w-0 break-words">{l.text}</span>
                <span className="tnum flex-none">{[l.quantity, l.unit].filter(Boolean).join(" ")}</span>
              </li>
            ))}
          </ul>
          {amounts ? (
            <div className="flex flex-col gap-1 border-t border-[var(--border)] pt-3">
              <Line name={t("shop.goodsTotal")}>{formatMoney(amounts.goods)}</Line>
              {isZero(amounts.delivery_fee) ? null : <Line name={t("shop.deliveryFee")}>{formatMoney(amounts.delivery_fee)}</Line>}
              {isZero(amounts.other) ? null : <Line name={t("shop.vat")}>{formatMoney(amounts.other)}</Line>}
              <Line name={t("shop.total")} strong>
                {formatMoney(amounts.total)}
              </Line>
            </div>
          ) : null}
        </Card>
      ) : null}
    </>
  );
}

/** Where one order is. Its link opens without signing in, so it shows no name, phone or address. */
export function OrderStatusView({ token, onBack, onPay }: { token: string; onBack: () => void; onPay: () => void }) {
  const t = useT();
  const { data, error, refetch } = useQuery({
    queryKey: ["shop", "order", token],
    queryFn: async ({ signal }) => (await bffJson(`/api/public/shop/orders/${encodeURIComponent(token)}`, orderStatusEnvelope, { signal })).data,
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const gone = isApiError(error) && (error.status === 404 || error.status === 410);
  return (
    <>
      <Top title={t("shop.track")} onBack={onBack} />
      <main className="flex flex-1 flex-col gap-3 p-4">
        {data && !gone ? (
          <Order order={data} onPay={onPay} />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
            <p role={error ? "alert" : "status"}>{t(gone ? "shop.orderGone" : error ? "shop.errOrder" : "shop.loadingOrder")}</p>
            {error && !gone ? <BigButton onClick={() => void refetch()}>{t("shop.tryAgain")}</BigButton> : null}
          </div>
        )}
      </main>
    </>
  );
}
