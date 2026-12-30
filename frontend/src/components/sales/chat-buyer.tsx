"use client";

import * as React from "react";
import { UsersRound } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { ChatOrderDetail } from "@/lib/api/schemas/chat-orders";
import type { ChatBuyerInput, CustomerRow, ShipToInput } from "@/lib/api/schemas/sales";
import { useT } from "@/lib/i18n/client";
import { ADDRESS_PART_NAMES, addressFormKeys } from "@/lib/thai-address";
import { detailInputCls, Labelled } from "./order-details";
import type { ShipToForm } from "./ship-to-fields";

/** Whose order a chat order is: somebody who buys for the first time, or a customer we have. */
export interface Buyer {
  isNew: boolean;
  /** of the new one */
  name: string;
  phone: string;
  /** the one we have, once chosen */
  known: CustomerRow | null;
  /** the phone number and the address of this order stay with the customer */
  keep: boolean;
  /** the LINE account the order came from is this customer's */
  link: boolean;
}

/** Nobody we know, but a name: somebody new, unless the person who checks it says otherwise. */
export function startBuyer({ customer, sender_name, line_name, phone }: ChatOrderDetail): Buyer {
  const name = sender_name ?? line_name ?? "";
  const isNew = !customer && name !== "";
  return { isNew, name, phone: phone ?? "", known: customer, keep: true, link: isNew };
}

/** What the order tells that this customer does not have yet. `shipTo`: null when it goes to their own address. */
function unknownOf(known: CustomerRow | null, chat: ChatOrderDetail, shipTo: ShipToForm | null) {
  const keys = addressFormKeys("address");
  const phone = (shipTo ? shipTo.phone : chat.phone)?.trim();
  const address = !!shipTo && ADDRESS_PART_NAMES.some((part) => shipTo[keys[part]]?.trim());
  return { phone: !known?.phone && !!phone, address: !known?.address && address };
}

const canLink = (buyer: Buyer, chat: ChatOrderDetail) =>
  !!chat.line_account && (buyer.isNew || (buyer.known?.line_status === "NONE" && !buyer.known.stands_for_everybody));

/** The part of the request that says who it is, and what stays with them. */
export function buyerInput(buyer: Buyer, customer_id: number | null, chat: ChatOrderDetail, form: ShipToForm | null, shipTo: ShipToInput | undefined): ChatBuyerInput {
  const link = buyer.link && canLink(buyer, chat) ? { link_line: true } : {};
  const address_parts = buyer.keep ? (shipTo?.address_parts ?? null) : null;
  if (customer_id === null) return { new_customer: { customer_name: buyer.name.trim(), phone: buyer.phone.trim() || null, address_parts }, ...link };
  const unknown = unknownOf(buyer.known, chat, form);
  const contact = {
    ...(unknown.phone ? { phone: (shipTo ? shipTo.phone : chat.phone) ?? null } : {}),
    ...(unknown.address ? { address_parts } : {}),
  };
  const keep = buyer.keep && buyer.known && !buyer.known.stands_for_everybody && Object.keys(contact).length > 0;
  return { customer_id, ...(keep ? { customer_contact: contact } : {}), ...link };
}

function Tick({ checked, onChange, label, hint }: { checked: boolean; onChange: (checked: boolean) => void; label: string; hint?: string }) {
  const id = React.useId();
  return (
    <div className="flex items-start gap-2 text-[13px]">
      <input id={id} type="checkbox" className="mt-[3px] h-4 w-4 flex-none" checked={checked} aria-describedby={hint ? `${id}-hint` : undefined} onChange={(e) => onChange(e.currentTarget.checked)} />
      <span className="flex min-w-0 flex-col">
        <label htmlFor={id}>{label}</label>
        {hint ? <span id={`${id}-hint`} className="text-[12px] text-[var(--muted)]">{hint}</span> : null}
      </span>
    </div>
  );
}

/** `children`: the search among the customers we have. */
export function ChatBuyer({ chat, buyer, onChange, shipTo, nameMissing, children }: {
  chat: ChatOrderDetail;
  buyer: Buyer;
  onChange: (next: Buyer) => void;
  shipTo: ShipToForm | null;
  nameMissing: boolean;
  children: React.ReactNode;
}) {
  const t = useT();
  const set = (change: Partial<Buyer>) => onChange({ ...buyer, ...change });
  const unknown = unknownOf(buyer.isNew ? null : buyer.known, chat, shipTo);
  const link = canLink(buyer, chat) ? (
    <Tick
      checked={buyer.link}
      onChange={(checked) => set({ link: checked })}
      label={chat.line_name ? t("chatOrders.linkNamed", { name: chat.line_name }) : t("chatOrders.link")}
      hint={t(buyer.isNew ? "chatOrders.linkNewHint" : "chatOrders.linkKnownHint")}
    />
  ) : null;

  if (!buyer.isNew) {
    const what = unknown.phone && unknown.address ? "keepBoth" : unknown.phone ? "keepPhone" : "keepAddress";
    return (
      <div className="flex flex-col gap-2">
        {children}
        {buyer.known?.stands_for_everybody ? (
          <p className="text-[12.5px] text-[var(--muted)]">{t("chatOrders.walkInNote")}</p>
        ) : buyer.known && (unknown.phone || unknown.address) ? (
          <Tick checked={buyer.keep} onChange={(checked) => set({ keep: checked })} label={t(`chatOrders.${what}`)} />
        ) : null}
        {link}
      </div>
    );
  }
  return (
    <section aria-label={t("chatOrders.newCustomer")} className="flex flex-col gap-3 rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-3">
      <div>
        <h3 className="text-[13px] font-semibold">{t("chatOrders.newCustomer")}</h3>
        <p className="text-[12.5px] text-[var(--muted)]">{t("chatOrders.newCustomerBody")}</p>
      </div>
      <div className="grid gap-3 min-[560px]:grid-cols-2">
        <Labelled id="so-buyer-name" label={t("sales.personName")}>
          <input id="so-buyer-name" className={detailInputCls} autoComplete="off" maxLength={255} aria-invalid={nameMissing} aria-describedby={nameMissing ? "so-buyer-name-error" : undefined} value={buyer.name} onChange={(e) => set({ name: e.currentTarget.value })} />
          {nameMissing ? <span id="so-buyer-name-error" className="text-[12px] text-[var(--danger)]">{t("chatOrders.nameMissing")}</span> : null}
        </Labelled>
        <Labelled id="so-buyer-phone" label={t("sales.personPhone")}>
          <input id="so-buyer-phone" className={detailInputCls} autoComplete="off" type="tel" inputMode="tel" maxLength={50} value={buyer.phone} onChange={(e) => set({ phone: e.currentTarget.value })} />
        </Labelled>
      </div>
      {unknown.address ? <Tick checked={buyer.keep} onChange={(checked) => set({ keep: checked })} label={t("chatOrders.keepNew")} /> : null}
      {link}
      <Button variant="ghost" size="sm" className="self-start" onClick={() => set({ isNew: false, link: false })}>
        <UsersRound aria-hidden className="h-4 w-4" />
        {t("chatOrders.knownInstead")}
      </Button>
    </section>
  );
}
