"use client";

import * as React from "react";
import { z } from "zod";

import { wantedSchema } from "@/lib/api/schemas/shop";

/**
 * What the customer's own phone remembers: the cart, whom to deliver to, and past orders for
 * "order again". It works without signing in; the orders of a LINE account that did sign in come
 * from the shop as well, but never an address.
 */
const KEY = "ims_shop";
const PAST_ORDERS = 10;

const memorySchema = z.object({
  cart: z.array(wantedSchema),
  contact: z.object({ pickup: z.boolean(), name: z.string(), phone: z.string(), address: z.string(), note: z.string() }),
  /** an order that was sent, until the shop's answer is known: sending again uses the same key */
  pending: z.object({ key: z.string(), lines: z.array(wantedSchema) }).nullable(),
  /** `token` opens the order's status; orders sent before there was one have none */
  past: z.array(z.object({ id: z.number(), at: z.string(), changed: z.boolean(), token: z.string().optional(), lines: z.array(wantedSchema) })),
});
export type ShopMemory = z.infer<typeof memorySchema>;

export const NOBODY: ShopMemory["contact"] = { pickup: false, name: "", phone: "", address: "", note: "" };
const EMPTY: ShopMemory = { cart: [], contact: NOBODY, pending: null, past: [] };

let current: ShopMemory | null = null;
const listeners = new Set<() => void>();

function read(): ShopMemory {
  if (current) return current;
  try {
    current = memorySchema.catch(EMPTY).parse(JSON.parse(localStorage.getItem(KEY) ?? "null"));
  } catch {
    current = EMPTY; // storage is off, or holds something else
  }
  return current;
}

export function remember(change: (memory: ShopMemory) => Partial<ShopMemory>) {
  const before = read();
  current = { ...before, ...change(before) };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // storage is off or full: it lasts until the page closes
  }
  listeners.forEach((tell) => tell());
}

export const addPast = (memory: ShopMemory, order: ShopMemory["past"][number]) =>
  [order, ...memory.past.filter((p) => p.id !== order.id)].slice(0, PAST_ORDERS);

/** Another tab changed it: read it again. */
function onStorage(event: StorageEvent) {
  if (event.key !== KEY && event.key !== null) return;
  current = null;
  listeners.forEach((tell) => tell());
}

function subscribe(tell: () => void) {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(tell);
  return () => {
    listeners.delete(tell);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

export const useShopMemory = () => React.useSyncExternalStore(subscribe, read, () => EMPTY);

/** For tests: forget what was read. */
export const forgetRead = () => {
  current = null;
};
