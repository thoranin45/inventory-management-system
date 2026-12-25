"use client";

import * as React from "react";

import type { DocKind } from "@/lib/api/schemas/document-trail";

/**
 * The way a person came to the document on the screen: the list they started
 * from, then each document they opened from another one. Owner 2026-12-24: "A > B
 * > C, and any earlier one can be pressed to go back".
 *
 *  - Opening a document from a list starts the trail; a link inside a document
 *    adds to it; a document that is already in it is gone back to, never added twice.
 *  - A document has a page. Those of the purchase side (bills, vouchers) open in
 *    a panel over the page or list they were opened from, so closing it is going
 *    back too.
 *  - The trail is kept for each address of this tab, so Reload and the browser's
 *    Back show the one that belongs there.
 */
export interface TrailStop {
  kind: DocKind;
  id: number;
  /** what the trail shows, e.g. "INV-2026-0121" */
  number: string;
}

export interface TrailList {
  /** the list as it was left: its page, filter and search are in the address */
  href: string;
  kind: DocKind;
  /** the documents it showed, for "previous" and "next" on a page */
  ids: number[];
}

export interface Trail {
  list: TrailList | null;
  stops: TrailStop[];
  /** which of the stops is on the screen; the ones after it were left by going back */
  at: number;
}

const LIST_PATH: Record<DocKind, string> = {
  SALES_ORDER: "/sales",
  PURCHASE_ORDER: "/purchase-orders",
  QUOTATION: "/quotations",
  INVOICE: "/invoices",
  ADJUSTMENT_NOTE: "/adjustment-notes",
  BILLING_NOTE: "/billing-notes",
  PAYMENT_RECEIPT: "/payment-receipts",
  SUPPLIER_BILL: "/supplier-bills",
  PAYMENT_VOUCHER: "/payment-vouchers",
};
export const listPath = (kind: DocKind) => LIST_PATH[kind];

/** Supplier bills and payment vouchers still open beside their list; every other document has a page. */
const hasPage = (kind: DocKind) => kind !== "SUPPLIER_BILL" && kind !== "PAYMENT_VOUCHER";
export const documentHref = (kind: DocKind, id: number) => (hasPage(kind) ? `${LIST_PATH[kind]}/${id}` : `${LIST_PATH[kind]}?open=${id}`);

const EMPTY: Trail = { list: null, stops: [], at: -1 };
const STORE = "ims.doc-trails";
const KEPT = 30;
/** The trail shows this many documents; older ones are folded into "…". */
export const SHOWN_STOPS = 3;

let current: Trail = EMPTY;
/** the next document that appears was opened from the one on the screen, or from a list */
let following = false;
const listeners = new Set<() => void>();

export const same = (a: Pick<TrailStop, "kind" | "id">, b: Pick<TrailStop, "kind" | "id">) => a.kind === b.kind && a.id === b.id;

function saved(): [string, Trail][] {
  try {
    const value: unknown = JSON.parse(window.sessionStorage.getItem(STORE) ?? "[]");
    return Array.isArray(value) ? (value as [string, Trail][]) : [];
  } catch {
    return [];
  }
}

function set(next: Trail, address?: string) {
  current = next;
  if (address) {
    try {
      const others = saved().filter(([key]) => key !== address);
      window.sessionStorage.setItem(STORE, JSON.stringify([...others, [address, next]].slice(-KEPT)));
    } catch {
      // no storage: the trail still works until the page is loaded again
    }
  }
  listeners.forEach((tell) => tell());
}

/** A row of a list was opened: the list is noted as it is now. Call it before going to the document. */
export function startTrail(kind: DocKind, rows: { id: number }[] = []) {
  const query = new URLSearchParams(window.location.search);
  query.delete("open"); // the panel an address opened, not the list
  const search = query.size > 0 ? `?${query}` : "";
  startFrom({ href: window.location.pathname + search, kind, ids: rows.map((r) => r.id) });
}

/** The same list again, for its next or previous document. */
export function startFrom(list: TrailList) {
  following = true;
  set({ list, stops: [], at: -1 });
}

/** Where going back to `stop` leads: a panel opens on its list as that was left. */
export function stopHref(stop: TrailStop, list: TrailList | null): string {
  if (!list || hasPage(stop.kind) || list.href.split("?")[0] !== LIST_PATH[stop.kind]) return documentHref(stop.kind, stop.id);
  return `${list.href}${list.href.includes("?") ? "&" : "?"}open=${stop.id}`;
}

/** A link from the document on the screen to another one was pressed, or a step of the trail itself. */
export function followTrail() {
  following = true;
}

/** `stop` is on the screen now. */
export function arriveAt(stop: TrailStop, address: string) {
  const base = following ? current : (saved().find(([key]) => key === address)?.[1] ?? EMPTY);
  const known = base.stops.findIndex((s) => same(s, stop));
  if (known >= 0) {
    set({ ...base, stops: base.stops.map((s, i) => (i === known ? stop : s)), at: known }, address);
  } else {
    const before = following ? base.stops.slice(0, base.at + 1) : [];
    set({ list: following ? base.list : null, stops: [...before, stop], at: before.length }, address);
  }
  following = false;
}

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};

/** Notes that this document is on the screen; null while something is over it. */
export function useArrival(stop: TrailStop | null) {
  const { kind, id, number } = stop ?? {};
  React.useEffect(() => {
    if (kind && id && number) arriveAt({ kind, id, number }, window.location.pathname + window.location.search);
  }, [kind, id, number]);
}

/** The trail up to this document; just itself until it has been noted. */
export function useDocTrail(stop: TrailStop | null): Trail {
  const trail = React.useSyncExternalStore(subscribe, () => current, () => EMPTY);
  if (!stop) return EMPTY;
  const at = trail.stops.findIndex((s) => same(s, stop));
  return at < 0 ? { list: null, stops: [stop], at: 0 } : { ...trail, stops: trail.stops.slice(0, at + 1), at };
}

/** Forget everything (tests). */
export function resetTrail() {
  following = false;
  current = EMPTY;
}
