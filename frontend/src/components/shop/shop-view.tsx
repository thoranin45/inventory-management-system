"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import { catalogueEnvelope, knowsPeople } from "@/lib/api/schemas/shop";
import { useT } from "@/lib/i18n/client";
import { BillsView } from "./bills";
import { Cart, CATALOGUE_KEY, Sent } from "./cart";
import { Goods } from "./goods";
import { MyOrdersView, SIGN_IN, useMyOrders } from "./my-orders";
import { OrderStatusView } from "./order-status";
import { BigButton, SignInLink, Top } from "./parts";
import { PayView, type About } from "./pay";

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

const SIGNS_IN = [null, "cart", "again", "bills"];

/** What a pay page is for, from its address. */
function aboutOf(query: URLSearchParams): About | null {
  const [order, bills] = [query.get("order"), query.get("bills")];
  return order ? { order } : bills ? { bills } : null;
}

/**
 * The order page for customers, from LINE, Messenger or any browser: goods, cart, sent, past orders, where an order is,
 * bills, and paying. The step is in
 * the address (`?view=cart`), so the phone's back button works and a menu button or a message can open one.
 */
export function ShopView() {
  const t = useT();
  const router = useRouter();
  const path = usePathname();
  const query = useSearchParams();
  const view = query.get("view");
  const order = view === "order" ? (query.get("order") ?? "") : null;
  const about = view === "pay" ? aboutOf(query) : null;
  const catalogue = useQuery({
    queryKey: CATALOGUE_KEY,
    enabled: order === null && about === null,
    queryFn: async ({ signal }) => (await bffJson("/api/public/shop", catalogueEnvelope, { signal })).data,
  });
  const mine = useMyOrders(!!catalogue.data && knowsPeople(catalogue.data)).data;
  useLineSignIn(!!catalogue.data?.line_login && mine?.signed_in === false && SIGNS_IN.includes(view), view);
  const go = (to?: "cart" | "again" | "bills") => router.push(to ? `${path}?view=${to}` : path);
  const track = (token: string) => router.push(`${path}?view=order&order=${encodeURIComponent(token)}`);

  const pay = (what: { order: string } | { bills: number[] }) => router.push(`${path}?view=pay&${"order" in what ? `order=${encodeURIComponent(what.order)}` : `bills=${what.bills.join(",")}`}`);

  let page: React.ReactNode;
  if (order !== null) page = <OrderStatusView token={order} onBack={() => go("again")} onPay={() => pay({ order })} />;
  else if (about) page = <PayView about={about} onBack={() => ("order" in about ? track(about.order) : go("bills"))} />;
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
  else if (view === "expired")
    page = (
      <>
        <Top title={t("shop.title")} />
        <main className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
          <p>{t("shop.expired")}</p>
          {catalogue.data.messenger ? <SignInLink href={catalogue.data.messenger}>{t("shop.backToChat")}</SignInLink> : null}
          <BigButton quiet onClick={() => router.replace(path)}>{t("shop.goOnUnknown")}</BigButton>
        </main>
      </>
    );
  else if (view === "bills") page = <BillsView catalogue={catalogue.data} onBack={() => go()} onPay={pay} />;
  else if (view === "again") page = <MyOrdersView catalogue={catalogue.data} onBack={() => go()} onCart={() => go("cart")} onOrder={track} onBills={() => go("bills")} />;
  else page = <Goods catalogue={catalogue.data} signedIn={mine?.signed_in ?? false} onCart={() => go("cart")} onAgain={() => go("again")} />;

  return (
    <div className="wc-shop">
      <div className="mx-auto flex min-h-dvh max-w-[560px] flex-col">{page}</div>
    </div>
  );
}
