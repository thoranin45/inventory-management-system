"use client";

import * as React from "react";

import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";

export interface FilterOption {
  key: string;
  label: string;
  count?: number;
  /** the count needs someone's action (e.g. awaiting approval): shown as a tinted pill when above 0 */
  attention?: boolean;
}

/**
 * Production version of the Phase 0.6 segmented filter strip.
 *  - flex-wrap: nowrap, horizontal-scrolls on narrow screens (only the strip,
 *    never the page)
 *  - ≥44px touch targets, clear active state, labels never overlap or clip
 *  - UI pack 1: sized to its tabs (w-fit is a definite width, so a flex-column
 *    parent cannot stretch it), so no empty tail shows after the last tab
 *  - soft motion (Owner 2026-12-11): one highlight glides to the chosen tab
 *    instead of jumping. It is measured from the active tab, so until it has a
 *    size (server render, tests, a tab with no box yet) the active tab keeps
 *    its own highlight and nothing moves.
 *  - the highlight leaves on the click itself (optimistic value), before the
 *    page has its new list, and it glides only to another tab: when a tab just
 *    changes size (a count, the font) the highlight follows at once.
 */
/** how long the glide in globals.css (.wc-tab-pill) lasts, with a little to spare */
const GLIDE_MS = 320;

interface PillBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

function sameBox(a: PillBox | null, b: PillBox | null) {
  if (!a || !b) return a === b;
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

export function FilterStrip({
  options,
  value,
  onChange,
  className,
  ariaLabel,
}: {
  options: FilterOption[];
  value: string;
  onChange: (key: string) => void;
  className?: string;
  ariaLabel?: string;
}) {
  const t = useT();
  const listRef = React.useRef<HTMLDivElement>(null);
  // the tab just clicked, until the page's own value catches up
  const [chosen, setChosen] = React.useOptimistic(value);
  const choose = (key: string) =>
    React.startTransition(() => {
      setChosen(key);
      onChange(key);
    });
  // The highlight's box inside the strip (null = not measured), and whether this
  // placement glides. The first one is instant, so it never slides in from the left.
  const [pill, setPill] = React.useState<PillBox | null>(null);
  const [glide, setGlide] = React.useState(false);
  const placed = React.useRef<{ key: string; movedAt: number } | null>(null);
  // what changes a tab's size: re-measure when it changes, not on every render
  const shape = options.map((o) => `${o.key}\u0000${o.label}\u0000${o.count ?? ""}`).join("\u0001");

  React.useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const tab = list.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      const next =
        tab && tab.offsetWidth > 0
          ? { x: tab.offsetLeft, y: tab.offsetTop, w: tab.offsetWidth, h: tab.offsetHeight }
          : null;
      setPill((cur) => (sameBox(cur, next) ? cur : next));
      if (!next) {
        placed.current = null;
        return;
      }
      const last = placed.current;
      if (!last) placed.current = { key: chosen, movedAt: -GLIDE_MS };
      else if (last.key !== chosen) placed.current = { key: chosen, movedAt: performance.now() };
      // a count that arrives during the glide only bends it, it does not cut it short
      setGlide(performance.now() - (placed.current?.movedAt ?? -GLIDE_MS) < GLIDE_MS);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    // a tab changes size when the font arrives, a count changes or the layout switches
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    list.querySelectorAll('[role="tab"]').forEach((tab) => observer.observe(tab));
    return () => observer.disconnect();
  }, [chosen, shape]);

  // On a narrow screen the chosen tab can sit outside the strip, e.g. when the page opens on it.
  const pillX = pill?.x;
  const pillW = pill?.w;
  React.useEffect(() => {
    const list = listRef.current;
    if (!list || pillX === undefined || pillW === undefined) return;
    if (pillX < list.scrollLeft) list.scrollLeft = pillX;
    else if (pillX + pillW > list.scrollLeft + list.clientWidth) list.scrollLeft = pillX + pillW - list.clientWidth;
  }, [pillX, pillW]);

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={ariaLabel ?? t("common.filter")}
      className={cn(
        "wc-tab-strip wc-scrollbar-none relative inline-flex w-fit max-w-full flex-nowrap gap-[2px] overflow-x-auto rounded-[var(--r-sm)] border border-[var(--border)] bg-[var(--surface-sunken)] p-[2px]",
        className,
      )}
    >
      {pill ? (
        <span
          aria-hidden
          data-testid="filter-strip-pill"
          className="wc-tab-pill"
          data-glide={glide ? "" : undefined}
          style={{ transform: `translate(${pill.x}px, ${pill.y}px)`, width: pill.w, height: pill.h }}
        />
      ) : null}
      {options.map((o) => {
        const active = o.key === chosen;
        return (
          <button
            key={o.key}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => choose(o.key)}
            className={cn(
              // relative: painted above the highlight, which sits before the tabs
              "relative flex flex-none items-center gap-[5px] whitespace-nowrap rounded-[var(--r-xs)] px-3 text-[12px] font-semibold transition-colors duration-[var(--dur-3)] ease-[var(--ease-out-soft)]",
              "min-h-9 max-[1023.98px]:min-h-11",
              active
                ? cn("text-[var(--foreground)]", !pill && "bg-[var(--surface)] shadow-[var(--shadow-sm)]")
                : "text-[var(--muted)] hover:text-[var(--foreground)]",
            )}
          >
            {o.label}
            {/* the space reaches only the tab's spoken name ("Pending 3"); the flex gap spaces it on screen */}
            {o.count !== undefined ? " " : null}
            {o.count !== undefined ? (
              o.attention && o.count > 0 ? (
                <span className="tnum rounded-full bg-[var(--warning-subtle)] px-[6px] text-[10.5px] font-semibold leading-[16px] text-[var(--warning)]">
                  {o.count}
                </span>
              ) : (
                <span className="tnum text-[10px] font-medium opacity-70">{o.count}</span>
              )
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
