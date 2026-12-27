"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import { catalogueEnvelope } from "@/lib/api/schemas/shop";
import { useT } from "@/lib/i18n/client";
import { Cart, CATALOGUE_KEY, Sent } from "./cart";
import { Goods } from "./goods";
import { MyOrdersView, SIGN_IN, useMyOrders } from "./my-orders";
import { OrderStatusView } from "./order-status";
import { BigButton, Top } from "./parts";

/**
 * Inside LINE the page signs in by itself, where LINE asks for no password: once a visit, so whoever
 * says no there is not asked over and over. In any other browser it is a button (MyOrdersView).
 */
function useLineSignIn(needed: boolean, view: string | null) {
  React.useEffect(() => {
    if (!needed || !/\bLine\//.test(navigator.userAgent)) return;
    try {
      if (sessionStorage.getItem(ASKED)) return;
      sessionStorage.setItem(ASKED, "1");
    } catch {
      return; // can't remember having asked
    }
    window.location.replace(`${SIGN_IN}?back=${view ?? ""}`);
  }, [needed, view]);
}
const ASKED = "ims_shop_line_asked";

/**
 * The order page for customers: goods, cart, sent, past orders, and where an order is. The step is in
 * the address (`?view=cart`), so the phone's back button works and a menu button or a message can open one.
 */
export function ShopView() {
  const t = useT();
  const router = useRouter();
  const path = usePathname();
  const query = useSearchParams();
  const view = query.get("view");
  const order = view === "order" ? (query.get("order") ?? "") : null;
  const catalogue = useQuery({
    queryKey: CATALOGUE_KEY,
    enabled: order === null,
    queryFn: async ({ signal }) => (await bffJson("/api/public/shop", catalogueEnvelope, { signal })).data,
  });
  const mine = useMyOrders(catalogue.data?.line_login ?? false).data;
  useLineSignIn(mine?.signed_in === false && (view === null || view === "cart" || view === "again"), view);
  const go = (to?: "cart" | "again") => router.push(to ? `${path}?view=${to}` : path);
  const track = (token: string) => router.push(`${path}?view=order&order=${encodeURIComponent(token)}`);

  let page: React.ReactNode;
  if (order !== null) page = <OrderStatusView token={order} onBack={() => go("again")} />;
  else if (view === "sent") page = <Sent onShop={() => router.replace(path)} onOrder={track} />;
  else if (!catalogue.data)
    page = (
      <>
        <Top title={t("shop.title")} />
        <main className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
          <p role={catalogue.isError ? "alert" : "status"}>{t(catalogue.isError ? "shop.errLoad" : "shop.loading")}</p>
          {catalogue.isError ? <BigButton onClick={() => void catalogue.refetch()}>{t("shop.tryAgain")}</BigButton> : null}
        </main>
      </>
    );
  else if (view === "cart") page = <Cart catalogue={catalogue.data} onBack={() => go()} onSent={() => router.replace(`${path}?view=sent`)} />;
  else if (view === "again") page = <MyOrdersView catalogue={catalogue.data} onBack={() => go()} onCart={() => go("cart")} onOrder={track} />;
  else page = <Goods catalogue={catalogue.data} signedIn={mine?.signed_in ?? false} onCart={() => go("cart")} onAgain={() => go("again")} />;

  return (
    <div className="wc-shop">
      <div className="mx-auto flex min-h-dvh max-w-[560px] flex-col">{page}</div>
    </div>
  );
}
