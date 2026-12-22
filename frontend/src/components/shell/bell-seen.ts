import * as React from "react";

import type { BellItem } from "@/lib/api/schemas/dashboard";

/**
 * What each user had already seen in the bell, as the count per line. Kept in
 * this browser: it only decides whether the bell shows a mark. A line is new
 * when its count is higher than the last time the list was opened.
 */
const KEY = "akk_bell_seen";
type Seen = Record<string, number>;

const listeners = new Set<() => void>();
/** Used only when storage is blocked, so opening the list still clears the mark until reload. */
let memory: string | null = null;

function read(): string {
  try {
    return window.localStorage.getItem(KEY) ?? "{}";
  } catch {
    return memory ?? "{}";
  }
}

function parse(raw: string): Record<string, Seen> {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "object" && value !== null ? (value as Record<string, Seen>) : {};
  } catch {
    return {}; // unreadable: everything is new
  }
}

function write(user: string, seen: Seen) {
  const raw = JSON.stringify({ ...parse(read()), [user]: seen });
  try {
    window.localStorage.setItem(KEY, raw);
  } catch {
    memory = raw;
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener); // opened in another tab
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function useBellSeen(user: string, items: BellItem[] | undefined) {
  // null while the server's markup is taken over: no mark until storage is read
  const raw = React.useSyncExternalStore<string | null>(subscribe, read, () => null);
  const seen = React.useMemo(() => (raw === null ? null : (parse(raw)[user] ?? {})), [raw, user]);

  // finished work lowers what was seen, so the same number is new again when it comes back
  React.useEffect(() => {
    if (!seen || !items) return;
    const now = new Map(items.map((item) => [item.code, item.count]));
    const lower = Object.fromEntries(Object.entries(seen).map(([code, count]) => [code, Math.min(count, now.get(code) ?? 0)]));
    if (Object.keys(seen).some((code) => lower[code] !== seen[code])) write(user, lower);
  }, [items, seen, user]);

  const fresh = seen ? (items ?? []).filter((item) => item.count > (seen[item.code] ?? 0)).map((item) => item.code) : [];
  const markSeen = () => {
    if (items) write(user, Object.fromEntries(items.map((item) => [item.code, item.count])));
  };
  return { fresh, markSeen };
}
