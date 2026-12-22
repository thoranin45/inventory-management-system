import * as React from "react";

/** The steps only a person can check. */
export const HAND_STEPS = ["money", "bank", "profit", "tax", "pack"] as const;
export type HandStep = (typeof HAND_STEPS)[number];

/**
 * What has been ticked, per period. Kept in this browser: a reminder for the
 * person closing the month, not a record. The audit log keeps who closed it.
 */
const KEY = "akk_month_end";

function readAll(): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "{}");
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {}; // blocked or unreadable: start with nothing ticked
  }
}

function writeAll(all: Record<string, unknown>) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* storage blocked: the ticks last until the page is left */
  }
}

/** Mount one per period (`key={periodId}`). */
export function useTicks(periodId: number) {
  const [ticked, setTicked] = React.useState<HandStep[]>(() => {
    const saved = readAll()[periodId];
    return Array.isArray(saved) ? HAND_STEPS.filter((step) => saved.includes(step)) : [];
  });
  const toggle = (step: HandStep) => {
    const next = ticked.includes(step) ? ticked.filter((other) => other !== step) : [...ticked, step];
    setTicked(next);
    writeAll({ ...readAll(), [periodId]: next });
  };
  return { ticked, toggle };
}

export function forgetTicks(periodIds: number[]) {
  writeAll(Object.fromEntries(Object.entries(readAll()).filter(([id]) => !periodIds.includes(Number(id)))));
}
