"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import { catalogueEnvelope } from "@/lib/api/schemas/shop";
import { useT } from "@/lib/i18n/client";
import { Cart, CATALOGUE_KEY, Sent } from "./cart";
import { Again, Goods } from "./goods";
import { BigButton, Top } from "./parts";

/**
 * The order page for customers: goods, cart, sent, and past orders. The step is in the address
 * (`?view=cart`), so the phone's back button works and a menu button can open "order again".
 */
export function ShopView() {
  const t = useT();
  const router = useRouter();
  const path = usePathname();
  const view = useSearchParams().get("view");
  const catalogue = useQuery({
    queryKey: CATALOGUE_KEY,
    queryFn: async ({ signal }) => (await bffJson("/api/public/shop", catalogueEnvelope, { signal })).data,
  });
  const go = (to?: "cart" | "again") => router.push(to ? `${path}?view=${to}` : path);

  let page: React.ReactNode;
  if (view === "sent") page = <Sent onShop={() => router.replace(path)} />;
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
  else if (view === "again") page = <Again catalogue={catalogue.data} onBack={() => go()} onCart={() => go("cart")} />;
  else page = <Goods catalogue={catalogue.data} onCart={() => go("cart")} onAgain={() => go("again")} />;

  return (
    <div className="wc-shop">
      <div className="mx-auto flex min-h-dvh max-w-[560px] flex-col">{page}</div>
    </div>
  );
}
