"use client";

import * as React from "react";
import { ReceiptText } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { bffJson } from "@/lib/api/browser";
import { apiEnvelope } from "@/lib/api/schemas/common";
import { myOrdersEnvelope, priced, type Catalogue, type MyOrders, type OrderStatus, type Wanted } from "@/lib/api/schemas/shop";
import { plainNumber } from "@/lib/api/schemas/units";
import { formatMoney } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import { NOBODY, remember, useShopMemory, type ShopMemory } from "@/lib/shop-memory";
import { putInCart } from "./goods";
import { StageBadge } from "./order-status";
import { BigButton, Card, Notice, SignInLink, Top, useOrderDate } from "./parts";

const MY_ORDERS_KEY = ["shop", "mine"];
export const SIGN_IN = "/api/public/line-login";
const NOBODYS: MyOrders = { signed_in: false, orders: [] };

/** The orders of the LINE account that signed in, where the shop has that. */
export function useMyOrders(lineLogin: boolean) {
  return useQuery({
    queryKey: MY_ORDERS_KEY,
    enabled: lineLogin,
    queryFn: async ({ signal }) => (await bffJson("/api/public/shop/orders", myOrdersEnvelope, { signal })).data,
    refetchOnWindowFocus: "always",
    retry: false,
  });
}

interface Past {
  id: number;
  at: string;
  token?: string;
  lines: Wanted[];
  /** what the shop knows of it, when it told us */
  known?: OrderStatus;
}

/** What the shop knows of, and what only this phone remembers, newest first. */
export function pastOrders(mine: MyOrders, past: ShopMemory["past"]): Past[] {
  const known = mine.orders.map((o) => ({ id: o.id, at: o.received_at, token: o.token, lines: o.again.map((l) => ({ ...l, quantity: plainNumber(l.quantity) })), known: o }));
  return [...known, ...past.filter((p) => !known.some((k) => k.id === p.id))].sort((a, b) => b.id - a.id);
}

/** Past orders: where each is, and the same once more, with today's products and prices. */
export function MyOrdersView({ catalogue, onBack, onCart, onOrder, onBills }: {
  catalogue: Catalogue;
  onBack: () => void;
  onCart: () => void;
  onOrder: (token: string) => void;
  onBills: () => void;
}) {
  const t = useT();
  const date = useOrderDate();
  const client = useQueryClient();
  const { past } = useShopMemory();
  const mine = useMyOrders(catalogue.line_login);
  const [forgetting, setForgetting] = React.useState(false);
  const { signed_in: signedIn } = mine.data ?? NOBODYS;
  const orders = pastOrders(mine.data ?? NOBODYS, past);
  const forget = useMutation({
    mutationFn: async () => {
      if (signedIn) await bffJson(SIGN_IN, apiEnvelope(z.null()), { method: "DELETE" });
      remember(() => ({ past: [], contact: NOBODY }));
    },
    onSettled: () => client.invalidateQueries({ queryKey: MY_ORDERS_KEY }),
  });

  return (
    <>
      <Top title={t("shop.myOrders")} onBack={onBack} />
      <main className="flex flex-1 flex-col gap-3 p-4">
        {signedIn ? (
          <BigButton quiet onClick={onBills}>
            <ReceiptText aria-hidden className="h-5 w-5" />
            {t("shop.bills")}
          </BigButton>
        ) : null}
        {mine.isError ? <Notice>{t("shop.errMine")}</Notice> : null}
        {orders.length === 0 ? (
          <p role="status" className="py-8 text-center text-[var(--muted)]">
            {t(mine.isLoading ? "shop.loadingOrder" : signedIn ? "shop.noOrders" : "shop.noPast")}
          </p>
        ) : null}
        {orders.map((order) => {
          const { lines, gone, total } = priced(order.lines, catalogue.products);
          const { known, token } = order;
          return (
            <Card key={order.id} label={t("shop.orderNo", { id: order.id })}>
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <h2 className="text-[16px] font-semibold">{t("shop.orderNo", { id: order.id })}</h2>
                {known ? <StageBadge stage={known.stage} pickup={known.pickup} /> : null}
                <span className="w-full text-[14px] text-[var(--muted)]">{date(order.at)}</span>
              </div>
              <ul className="text-[15px]">
                {lines.length || !known
                  ? lines.map((l) => (
                      <li key={`${l.product_id} ${l.unit_id}`} className="flex justify-between gap-3">
                        <span>
                          {l.product.name} × {l.quantity} {l.choice.unit_name ?? ""}
                        </span>
                        <span className="tnum flex-none">{formatMoney(l.amount)}</span>
                      </li>
                    ))
                  : known.lines.map((l, n) => <li key={n}>{[l.text, l.quantity && `× ${l.quantity}`, l.unit].filter(Boolean).join(" ")}</li>)}
              </ul>
              {gone ? <Notice>{t("shop.goneN", { n: gone })}</Notice> : null}
              {lines.length ? (
                <BigButton
                  onClick={() => {
                    remember(({ cart }) => ({ cart: putInCart(cart, lines.map(({ product_id, unit_id, quantity }) => ({ product_id, unit_id, quantity }))) }));
                    onCart();
                  }}
                >
                  {t("shop.orderAgain")} <span className="tnum">{formatMoney(total)}</span>
                </BigButton>
              ) : null}
              {token ? (
                <BigButton quiet aria-label={t("shop.trackOrder", { id: order.id })} onClick={() => onOrder(token)}>
                  {t("shop.track")}
                </BigButton>
              ) : null}
            </Card>
          );
        })}
        {catalogue.line_login && mine.data && !signedIn ? (
          <SignInLink href={`${SIGN_IN}?back=again`}>{t("shop.signIn")}</SignInLink>
        ) : null}
        {orders.length ? <p className="text-[14px] text-[var(--muted)]">{t(signedIn ? "shop.lineNote" : "shop.memoryNote")}</p> : null}
        {past.length || signedIn ? (
          <>
            {forget.isError ? <Notice tone="danger">{t("shop.errForget")}</Notice> : null}
            <BigButton
              quiet
              disabled={forget.isPending}
              onClick={() => {
                if (forgetting) forget.mutate();
                setForgetting(!forgetting);
              }}
            >
              {t(forgetting ? "shop.forgetSure" : signedIn ? "shop.forgetSignOut" : "shop.forget")}
            </BigButton>
          </>
        ) : null}
      </main>
    </>
  );
}
