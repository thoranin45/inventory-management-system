import * as React from "react";
import { z } from "zod";

import { counterSaleSchema, type CounterSale } from "@/lib/api/schemas/counter-sales";
import { billSchema, newBill, type Bill } from "@/lib/counter-bill";
import { sessionStore } from "@/lib/idempotent-draft";

/**
 * The bill being made and the ones put aside, kept for this tab and this person.
 * Loading the page again must lose neither the goods nor the bill's id: a bill
 * that was sent without an answer has to be sent again under the same one. The sale
 * just made stays as well, with the change to give, until the next customer is called.
 */
const stateSchema = z.object({ bill: billSchema, parked: z.array(billSchema), done: counterSaleSchema.nullish() });
export interface CounterState {
  bill: Bill;
  parked: Bill[];
  done?: CounterSale | null;
}

const EMPTY: CounterState = { bill: newBill("not-ready"), parked: [] };
const listeners = new Set<() => void>();
/** the last state and the text it was read from, so reading it again gives the same object */
let seen: { key: string; raw: string | null; state: CounterState } | null = null;

const keyFor = (userId: number) => `akk_counter:${userId}`;

function stored(key: string): string | null {
  try {
    return sessionStore()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function read(key: string): CounterState {
  const raw = stored(key);
  if (seen?.key === key && seen.raw === raw) return seen.state;
  let state: CounterState | null = null;
  try {
    const parsed = stateSchema.safeParse(raw === null ? null : JSON.parse(raw));
    state = parsed.success ? parsed.data : null;
  } catch {
    /* not ours: start with an empty bill */
  }
  seen = { key, raw, state: state ?? { bill: newBill(), parked: [] } };
  return seen.state;
}

function write(key: string, state: CounterState): void {
  try {
    sessionStore()?.setItem(key, JSON.stringify(state));
  } catch {
    /* storage blocked or full: the bill still lives until the page is left */
  }
  seen = { key, raw: stored(key), state };
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useCounterState(userId: number): [CounterState, (change: (state: CounterState) => CounterState) => void] {
  const key = keyFor(userId);
  const state = React.useSyncExternalStore(
    subscribe,
    () => read(key),
    () => EMPTY,
  );
  const update = React.useCallback((change: (state: CounterState) => CounterState) => write(key, change(read(key))), [key]);
  return [state, update];
}
