import type { Metadata } from "next";
import { Suspense } from "react";

import { ShopView } from "@/components/shop/shop-view";
import { getServerT } from "@/lib/i18n/server";
import "./shop.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return { title: { absolute: (await getServerT())("shop.title") }, robots: { index: false, follow: false } };
}

/** Customers order here, from the shop's chat in LINE or Messenger, or any browser. No sign-in. */
export default function ShopPage() {
  return (
    <Suspense>
      <ShopView />
    </Suspense>
  );
}
