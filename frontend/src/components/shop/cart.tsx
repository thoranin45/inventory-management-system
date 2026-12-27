"use client";

import * as React from "react";
import { CircleCheck } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import { isApiError } from "@/lib/api/errors";
import { phoneOk, priced, receivedEnvelope, sameLine, type Catalogue, type Wanted } from "@/lib/api/schemas/shop";
import { formatMoney } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { addPast, remember, useShopMemory, type ShopMemory } from "@/lib/shop-memory";
import { cn } from "@/lib/utils";
import { BigButton, Notice, Stepper, Top, useUnitText } from "./parts";

export const CATALOGUE_KEY = ["shop", "catalogue"];
const LONGEST = { name: 255, phone: 50, address: 500, note: 500 } as const;

/** What to tell the customer. Without an answer it is not known if the order got there: sending again is safe. */
function problemOf(error: unknown): MessageKey {
  const kind = isApiError(error) ? error.kind : "unknown";
  if (kind === "conflict") return "shop.errChanged";
  if (kind === "validation") return "shop.errCheck";
  if (kind === "rate_limited") return "shop.errBusy";
  return "shop.errUnknown";
}

/** One key per order, kept until the shop's answer is known, so a second tap or a retry is the same order. */
function orderInProgress(lines: Wanted[]): NonNullable<ShopMemory["pending"]> {
  let pending: ShopMemory["pending"] = null;
  remember((memory) => ({ pending: (pending = memory.pending ?? { key: newKey(), lines }) }));
  return pending!;
}

/** A UUID. `crypto.randomUUID` exists only on HTTPS and localhost; a test system in the shop's network may be neither. */
function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

function Field({ id, label, error, children }: { id: string; label: string; error?: string | false; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      {children}
      {error ? (
        <span id={`${id}-error`} className="text-[14px] text-[var(--danger)]">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function Cart({ catalogue, onBack, onSent }: { catalogue: Catalogue; onBack: () => void; onSent: () => void }) {
  const t = useT();
  const unitText = useUnitText();
  const client = useQueryClient();
  const { cart, contact } = useShopMemory();
  const [checked, setChecked] = React.useState(false);
  const { lines, gone, total } = priced(cart, catalogue.products);
  const wanted = lines.map(({ product_id, unit_id, quantity }) => ({ product_id, unit_id, quantity }));

  const missing = {
    name: !contact.name.trim(),
    phone: !phoneOk(contact.phone),
    address: !contact.pickup && !contact.address.trim(),
  };
  const send = useMutation({
    retry: false,
    mutationFn: async () => {
      const pending = orderInProgress(wanted);
      const { data } = await bffJson("/api/public/shop", receivedEnvelope, {
        method: "POST",
        json: {
          order_key: pending.key,
          ...contact,
          address: contact.pickup ? null : contact.address,
          lines: lines.map((l) => ({ product_id: l.product_id, unit_id: l.unit_id, quantity: l.quantity, unit_price: l.choice.price })),
        },
      });
      return { ...data, lines: data.changed ? pending.lines : wanted };
    },
    onSuccess: ({ id, changed, token, lines: sent }) => {
      // an edited cart did not reach the shop: it stays, for the customer to send as an order of its own or to empty
      remember((memory) => ({ cart: changed ? memory.cart : [], contact: { ...memory.contact, note: "" }, pending: null, past: addPast(memory, { id, changed, token, at: new Date().toISOString(), lines: sent }) }));
      void client.invalidateQueries({ queryKey: ["shop", "mine"] });
      onSent();
    },
    onError: (error) => {
      if (isApiError(error) && error.kind === "conflict") void client.invalidateQueries({ queryKey: CATALOGUE_KEY });
    },
  });

  const change = (line: Wanted, quantity: string | null) =>
    remember((memory) => ({
      cart: memory.cart.flatMap((l) => (!sameLine(l, line) ? [l] : quantity === null ? [] : [{ ...l, quantity }])),
    }));
  const fill = (part: Partial<ShopMemory["contact"]>) => remember((memory) => ({ contact: { ...memory.contact, ...part } }));
  const field = (name: keyof typeof LONGEST) => ({
    id: `shop-${name}`,
    value: contact[name],
    maxLength: LONGEST[name],
    "aria-invalid": checked && name !== "note" && missing[name],
    "aria-describedby": checked && name !== "note" && missing[name] ? `shop-${name}-error` : undefined,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => fill({ [name]: e.target.value }),
  });
  const submit = () => {
    setChecked(true);
    const first = (["name", "phone", "address"] as const).find((name) => missing[name]);
    if (first) {
      const input = document.getElementById(`shop-${first}`);
      input?.focus({ preventScroll: true });
      input?.scrollIntoView({ block: "center" }); // not behind the bar at the bottom
    } else if (!send.isPending) send.mutate();
  };

  return (
    <>
      <Top title={t("shop.cart")} onBack={onBack} />
      <main className="flex flex-1 flex-col gap-5 p-4">
        {gone ? <Notice>{t("shop.goneN", { n: gone })}</Notice> : null}
        <section aria-label={t("shop.cart")} className="rounded-[14px] border border-[var(--border)] bg-[var(--surface)] px-4">
          {lines.length === 0 ? <p className="py-6 text-center text-[var(--muted)]">{t("shop.emptyCart")}</p> : null}
          <ul>
            {lines.map((l) => (
              <li key={`${l.product_id} ${l.unit_id}`} className="flex flex-col gap-2 border-b border-[var(--border)] py-3">
                <div className="flex justify-between gap-3">
                  <span className="break-words font-medium">{l.product.name}</span>
                  <span className="tnum flex-none font-semibold">{formatMoney(l.amount)}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[14px] text-[var(--muted)]">
                    {formatMoney(l.choice.price)} / {unitText(l.product, l.choice)}
                  </span>
                  <Stepper value={l.quantity} onChange={(quantity) => change(l, quantity)} onRemove={() => change(l, null)} name={l.product.name} />
                </div>
              </li>
            ))}
          </ul>
          <BigButton quiet onClick={onBack}>
            {t("shop.addMore")}
          </BigButton>
        </section>

        {lines.length ? (
          <>
            <fieldset className="grid grid-cols-2 gap-2">
              <legend className="mb-2 font-semibold">{t("shop.way")}</legend>
              {[false, true].map((pickup) => (
                <button
                  key={String(pickup)}
                  type="button"
                  aria-pressed={contact.pickup === pickup}
                  onClick={() => fill({ pickup })}
                  className={cn("min-h-[52px] rounded-[12px] border-2 bg-[var(--surface)] font-semibold", contact.pickup === pickup ? "border-[var(--primary)] !bg-[var(--accent-subtle)]" : "border-[var(--border)]")}
                >
                  {t(pickup ? "shop.pickup" : "shop.ship")}
                </button>
              ))}
            </fieldset>
            <Field id="shop-name" label={t("shop.name")} error={checked && missing.name && t("shop.nameNeeded")}>
              <input autoComplete="name" {...field("name")} />
            </Field>
            <Field id="shop-phone" label={t("shop.phone")} error={checked && missing.phone && t("shop.phoneNeeded")}>
              <input type="tel" inputMode="tel" autoComplete="tel" {...field("phone")} />
            </Field>
            {contact.pickup ? null : (
              <Field id="shop-address" label={t("shop.address")} error={checked && missing.address && t("shop.addressNeeded")}>
                <textarea rows={3} autoComplete="street-address" placeholder={t("shop.addressHint")} {...field("address")} />
              </Field>
            )}
            <Field id="shop-note" label={t("shop.note")}>
              <textarea rows={2} {...field("note")} />
            </Field>
            <p className="rounded-[12px] bg-[var(--accent-subtle)] p-3 text-[15px]">{t("shop.notYet")}</p>
            <p className="text-[14px] text-[var(--muted)]">{t("shop.privacy")}</p>
          </>
        ) : null}
      </main>
      {lines.length ? (
        <div className="wc-shop-bottom flex flex-col gap-2">
          {send.isError ? <Notice tone="danger">{t(problemOf(send.error))}</Notice> : null}
          <div className="flex justify-between gap-3">
            <span>{t("shop.goodsTotal")}</span>
            <strong className="tnum">{formatMoney(total)}</strong>
          </div>
          <BigButton disabled={send.isPending} onClick={submit}>
            {t(send.isPending ? "shop.sending" : "shop.send")}
          </BigButton>
        </div>
      ) : null}
    </>
  );
}

export function Sent({ onShop, onOrder }: { onShop: () => void; onOrder: (token: string) => void }) {
  const t = useT();
  const order = useShopMemory().past[0];
  const token = order?.token;
  return (
    <>
      <Top title={t("shop.sentTitle")} />
      <main className="flex flex-1 flex-col items-center gap-4 p-6 text-center">
        {order ? (
          <>
            <CircleCheck aria-hidden className="mt-6 h-16 w-16 text-[var(--primary)]" />
            <h2 className="text-[22px] font-semibold">{t("shop.received")}</h2>
            <p className="tnum text-[18px] font-semibold">{t("shop.orderNo", { id: order.id })}</p>
            {order.changed ? <Notice>{t("shop.firstCounts")}</Notice> : null}
            <p>{t("shop.nextStep")}</p>
          </>
        ) : null}
        {token ? <BigButton onClick={() => onOrder(token)}>{t("shop.track")}</BigButton> : null}
        <BigButton quiet={!!token} onClick={onShop}>
          {t("shop.backToShop")}
        </BigButton>
      </main>
    </>
  );
}
