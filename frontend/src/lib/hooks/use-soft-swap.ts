"use client";

import * as React from "react";

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)"; // --ease-out-soft
const SWAP_MS = 300;
const ROW_MS = 240;
/** how faint the new list starts; not 0, which reads as a blink */
const FAINT = 0.5;

/** Is this another view (tab, filter, page, order) or the same one with a few rows added or removed? */
export function isAnotherView(before: string[], after: string[]): boolean {
  const had = new Set(before);
  const kept = after.filter((key) => had.has(key));
  if (kept.length * 2 < Math.max(before.length, after.length)) return true;
  // the rows that stayed, now in another order (a sorted column)
  const has = new Set(after);
  const order = before.filter((key) => has.has(key));
  return order.some((key, i) => key !== kept[i]);
}

function motionAllowed(el: HTMLElement) {
  return (
    typeof el.animate === "function" && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Soft change of a list (Owner 2026-12-23: switching tabs looked odd). `keys`
 * are the rows on screen, in order, or one word for a box without rows
 * ("loading", "empty"). When they turn into another view, the list fades in as
 * one block while its height eases from the old one to the new one, so the
 * page below it does not jump. When only a few rows are new, those alone fade
 * in and the rest stay still. Nothing happens on the first render, and with
 * reduced motion the list simply changes.
 *
 * The ref goes on a plain element around the list; new rows carry `data-row`.
 */
export function useSoftSwap(ref: React.RefObject<HTMLElement | null>, keys: string[]) {
  const signature = keys.join("\u0001");
  const shown = React.useRef<string[] | null>(null);
  const height = React.useRef(0);
  const running = React.useRef<Animation[]>([]);

  // The height the list had on screen last. The observer reports after layout,
  // so when new rows arrive this still holds the height of the old ones.
  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      height.current = el.offsetHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  React.useLayoutEffect(() => {
    const el = ref.current;
    const before = shown.current;
    const after = signature.split("\u0001");
    shown.current = after;
    if (!el || !before || before.join("\u0001") === signature || !motionAllowed(el)) return;

    if (!isAnotherView(before, after)) {
      const had = new Set(before);
      el.querySelectorAll<HTMLElement>("[data-row]").forEach((row) => {
        if (!had.has(row.dataset.row ?? "")) row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ROW_MS, easing: "ease-out" });
      });
      return;
    }

    // start from what is on screen now, also when a change interrupts another
    const from = Math.min(Number(getComputedStyle(el).opacity) || 1, FAINT);
    running.current.forEach((animation) => animation.cancel());
    running.current = [el.animate([{ opacity: from }, { opacity: 1 }], { duration: SWAP_MS, easing: EASE })];

    const box = el.firstElementChild;
    // beyond one screen the end of the list is out of sight: ease only what can be seen
    const limit = window.innerHeight;
    const start = Math.min(height.current, limit);
    const end = Math.min(el.offsetHeight, limit);
    if (!(box instanceof HTMLElement) || !start || Math.abs(start - end) < 2) return;
    running.current.push(
      box.animate(
        [
          { height: `${start}px`, overflow: "hidden" },
          { height: `${end}px`, overflow: "hidden" },
        ],
        { duration: SWAP_MS, easing: EASE },
      ),
    );
  }, [ref, signature]);
}
