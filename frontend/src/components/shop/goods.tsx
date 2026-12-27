"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Plus, RotateCcw } from "lucide-react";

import { compareDecimals, sumDecimals } from "@/lib/decimal";
import { isQuantity, lineAmount, priced, sameLine, type Catalogue, type ShopProduct, type Wanted } from "@/lib/api/schemas/shop";
import { formatMoney } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { NOBODY, remember, useShopMemory } from "@/lib/shop-memory";
import { cn } from "@/lib/utils";
import { BigButton, Notice, Picture, Stepper, Top, useUnitText } from "./parts";

/** One more of a line that is in the cart already, or a new line. A sum too large to order is left as it was. */
export function putInCart(cart: Wanted[], added: Wanted[]): Wanted[] {
  return added.reduce((lines, line) => {
    const there = lines.find((l) => sameLine(l, line));
    if (!there) return [...lines, line];
    const quantity = sumDecimals([there.quantity, line.quantity]).replace(/\.?0+$/, "");
    return lines.map((l) => (l === there && isQuantity(quantity) ? { ...l, quantity } : l));
  }, cart);
}

/** The unit and how many, from the bottom of the screen where a thumb reaches. */
function PickSheet({ product, onClose }: { product: ShopProduct; onClose: () => void }) {
  const { t } = useI18n();
  const unitText = useUnitText();
  const [choice, setChoice] = React.useState(product.choices[0]);
  const [quantity, setQuantity] = React.useState("1");
  return (
    <DialogPrimitive.Root open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="wc-overlay fixed inset-0 z-[80] bg-[rgba(16,25,26,0.55)]" />
        <DialogPrimitive.Content aria-describedby={undefined} className="wc-shop wc-shop-sheet flex flex-col gap-4">
          <div className="flex items-center gap-4">
            <Picture product={product} size={88} />
            <DialogPrimitive.Title className="text-[20px] font-semibold leading-snug">{product.name}</DialogPrimitive.Title>
          </div>
          <div role="radiogroup" aria-label={t("shop.chooseUnit")} className="flex flex-col gap-2">
            {product.choices.map((c) => {
              const on = c.unit_id === choice.unit_id;
              return (
                <label
                  key={c.unit_id ?? 0}
                  className={cn(
                    "flex min-h-[52px] cursor-pointer items-center gap-3 rounded-[12px] border-2 px-4 py-2 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--focus)]",
                    on ? "border-[var(--primary)] bg-[var(--accent-subtle)]" : "border-[var(--border)]",
                  )}
                >
                  <input type="radio" name="shop-unit" checked={on} onChange={() => setChoice(c)} className="!h-5 !min-h-0 !w-5 flex-none accent-[var(--primary)]" />
                  <span className="flex-1 font-medium">{unitText(product, c)}</span>
                  <span className="tnum font-semibold">{formatMoney(c.price)}</span>
                </label>
              );
            })}
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="font-semibold">{t("shop.quantity")}</span>
            <Stepper value={quantity} onChange={setQuantity} name={product.name} />
          </div>
          <BigButton
            onClick={() => {
              remember(({ cart }) => ({ cart: putInCart(cart, [{ product_id: product.id, unit_id: choice.unit_id, quantity }]) }));
              onClose();
            }}
          >
            {t("shop.add")} <span className="tnum">{formatMoney(lineAmount(quantity, choice.price))}</span>
          </BigButton>
          <BigButton quiet onClick={onClose}>
            {t("shop.cancel")}
          </BigButton>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export function Goods({ catalogue, onCart, onAgain }: { catalogue: Catalogue; onCart: () => void; onAgain: () => void }) {
  const { t, locale } = useI18n();
  const { cart, past } = useShopMemory();
  const [find, setFind] = React.useState("");
  const [category, setCategory] = React.useState<string | null>(null);
  const [picked, setPicked] = React.useState<ShopProduct | null>(null);
  const { shop, products } = catalogue;
  const { lines, total } = priced(cart, products);
  const categories = [...new Set(products.flatMap((p) => p.category ?? []))].sort((a, b) => a.localeCompare(b, "th"));
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = products.filter((p) => (category === null || p.category === category) && words.every((w) => p.name.toLowerCase().includes(w)));
  const lowest = (p: ShopProduct) => p.choices.reduce((a, b) => (compareDecimals(b.price, a.price) < 0 ? b : a));
  const name = locale === "en" ? (shop.name_en ?? shop.name_th) : (shop.name_th ?? shop.name_en);

  return (
    <>
      <Top title={name ?? t("shop.title")}>
        <div className="flex flex-col gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-3">
          <input type="search" aria-label={t("shop.find")} placeholder={t("shop.find")} autoComplete="off" value={find} onChange={(e) => setFind(e.target.value)} />
          {categories.length > 1 ? (
            <div role="group" aria-label={t("shop.categories")} className="flex gap-2 overflow-x-auto [scrollbar-width:none]">
              {[null, ...categories].map((c) => (
                <button
                  key={c ?? ""}
                  type="button"
                  aria-pressed={category === c}
                  onClick={() => setCategory(c)}
                  className={cn("h-11 flex-none rounded-full border px-4 text-[15px] font-medium", category === c ? "border-[#10191a] bg-[#10191a] text-white" : "border-[var(--border-strong)]")}
                >
                  {c ?? t("shop.all")}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </Top>
      <main className="flex-1 px-4 pb-4">
        {past.length ? (
          <BigButton quiet onClick={onAgain}>
            <RotateCcw aria-hidden className="h-5 w-5" />
            {t("shop.again")}
          </BigButton>
        ) : null}
        <ul>
          {shown.map((p) => {
            const from = lowest(p);
            return (
              <li key={p.id} className="border-b border-[var(--border)]">
                <button type="button" onClick={() => setPicked(p)} className="flex w-full items-center gap-3 py-[10px] text-left">
                  <Picture product={p} size={64} />
                  <span className="flex-1">
                    <span className="block break-words font-medium leading-snug">{p.name}</span>
                    <span className="tnum block text-[15px] font-semibold">
                      {t(p.choices.length > 1 ? "shop.from" : "shop.per", { price: formatMoney(from.price), unit: from.unit_name ?? t("shop.piece") })}
                    </span>
                  </span>
                  <span aria-hidden className="grid h-11 w-11 flex-none place-items-center rounded-[12px] bg-[var(--accent-subtle)] text-[var(--accent)]">
                    <Plus className="h-5 w-5" />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {shown.length === 0 ? <p className="py-8 text-center text-[var(--muted)]">{t(products.length ? "shop.notFound" : "shop.closed")}</p> : null}
      </main>
      {lines.length ? (
        <div className="wc-shop-bottom">
          <BigButton className="justify-between" onClick={onCart}>
            <span>{t("shop.openCart", { n: lines.length })}</span>
            <span className="tnum">{formatMoney(total)}</span>
          </BigButton>
        </div>
      ) : null}
      {picked ? <PickSheet key={picked.id} product={picked} onClose={() => setPicked(null)} /> : null}
    </>
  );
}

/** Past orders this phone remembers. Putting one in the cart takes today's products and prices. */
export function Again({ catalogue, onBack, onCart }: { catalogue: Catalogue; onBack: () => void; onCart: () => void }) {
  const { t, locale } = useI18n();
  const { past } = useShopMemory();
  const [forgetting, setForgetting] = React.useState(false);
  return (
    <>
      <Top title={t("shop.again")} onBack={onBack} />
      <main className="flex flex-1 flex-col gap-3 p-4">
        {past.length === 0 ? <p className="py-8 text-center text-[var(--muted)]">{t("shop.noPast")}</p> : null}
        {past.map((order) => {
          const { lines, gone, total } = priced(order.lines, catalogue.products);
          const date = new Date(order.at).toLocaleDateString(locale === "th" ? "th-TH" : "en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Bangkok" });
          return (
            <section key={order.id} aria-label={t("shop.orderNo", { id: order.id })} className="flex flex-col gap-2 rounded-[14px] border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex justify-between gap-3">
                <h2 className="text-[16px] font-semibold">{t("shop.orderNo", { id: order.id })}</h2>
                <span className="text-[14px] text-[var(--muted)]">{date}</span>
              </div>
              <ul className="text-[15px]">
                {lines.map((l) => (
                  <li key={`${l.product_id} ${l.unit_id}`} className="flex justify-between gap-3">
                    <span>
                      {l.product.name} × {l.quantity} {l.choice.unit_name ?? ""}
                    </span>
                    <span className="tnum flex-none">{formatMoney(l.amount)}</span>
                  </li>
                ))}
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
            </section>
          );
        })}
        {past.length ? (
          <>
            <p className="text-[14px] text-[var(--muted)]">{t("shop.memoryNote")}</p>
            <BigButton
              quiet
              onClick={() => {
                if (forgetting) remember(() => ({ past: [], contact: NOBODY }));
                setForgetting(!forgetting);
              }}
            >
              {t(forgetting ? "shop.forgetSure" : "shop.forget")}
            </BigButton>
          </>
        ) : null}
      </main>
    </>
  );
}
