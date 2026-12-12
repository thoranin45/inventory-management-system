"use client";

import * as React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { businessToday } from "@/lib/business-date";
import {
  WEEKDAYS_SHORT,
  addDays,
  addMonths,
  formatDateLong,
  formatMonthTitle,
  isoParts,
  monthGrid,
  withinRange,
  type Locale,
} from "@/lib/date-text";
import { useI18n } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";

/**
 * UI pack 2 month calendar (Owner's canvas style): Thai month names and
 * Buddhist-era years in Thai, English in English; Sunday first. The chosen
 * day is solid accent with white text; in a range the start is a lighter
 * tint, the days between a pale band and the end solid. Today has no frame,
 * only a small dot under the number while it is not selected.
 *
 * Keyboard (WAI-ARIA date grid): arrows move a day / a week, Home/End go to
 * the start/end of the week, PageUp/PageDown change month (with Shift, year),
 * Enter or Space picks the day. Only the focused day is in the tab order.
 */
export function Calendar({
  value,
  rangeStart,
  rangeEnd,
  min,
  max,
  onSelect,
  autoFocus,
  defaultMonth,
  onNavigate,
  nav = "both",
}: {
  /** the chosen day */
  value?: string;
  /** a from/to pair: both ends (inclusive) draw the range band around the chosen day */
  rangeStart?: string;
  rangeEnd?: string;
  min?: string;
  max?: string;
  onSelect: (iso: string) => void;
  autoFocus?: boolean;
  /** UI pack 3c (two-month range picker): the month to open on, any day in it */
  defaultMonth?: string;
  /** when set, the month arrows ask the parent to move (both months move together) */
  onNavigate?: (months: number) => void;
  /** which month arrows to show (the left month shows "prev", the right "next") */
  nav?: "both" | "prev" | "next";
}) {
  const { locale, t } = useI18n();
  const loc = locale as Locale;
  const today = businessToday();
  const anchor = defaultMonth || value || rangeEnd || rangeStart || today;
  const [focused, setFocused] = React.useState(anchor);
  const { y, m } = isoParts(focused);
  const grid = monthGrid(y, m);
  const dayRefs = React.useRef(new Map<string, HTMLButtonElement>());
  const moved = React.useRef(Boolean(autoFocus));

  React.useEffect(() => {
    if (!moved.current) return;
    dayRefs.current.get(focused)?.focus();
  }, [focused]);

  const move = (next: string) => {
    moved.current = true;
    setFocused(next);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const { y: fy, m: fm, d: fd } = isoParts(focused);
    let next: string | null = null;
    switch (e.key) {
      case "ArrowLeft": next = addDays(focused, -1); break;
      case "ArrowRight": next = addDays(focused, 1); break;
      case "ArrowUp": next = addDays(focused, -7); break;
      case "ArrowDown": next = addDays(focused, 7); break;
      case "Home": next = addDays(focused, -new Date(Date.UTC(fy, fm - 1, fd)).getUTCDay()); break;
      case "End": next = addDays(focused, 6 - new Date(Date.UTC(fy, fm - 1, fd)).getUTCDay()); break;
      case "PageUp": next = addMonths(focused, e.shiftKey ? -12 : -1); break;
      case "PageDown": next = addMonths(focused, e.shiftKey ? 12 : 1); break;
      default: return;
    }
    e.preventDefault();
    move(next);
  };

  // a range shows only when both ends are set and differ; otherwise the chosen day is single
  const hasRange = Boolean(rangeStart && rangeEnd && rangeStart < rangeEnd);

  return (
    <div className="flex w-[280px] flex-col gap-2" onKeyDown={onKeyDown}>
      <div className="flex items-center gap-2">
        {nav === "next" ? (
          <span aria-hidden className="h-8 w-8 flex-none" />
        ) : (
          <button
            type="button"
            aria-label={t("picker.prevMonth")}
            onClick={() => (onNavigate ? onNavigate(-1) : setFocused(addMonths(focused, -1)))}
            className="grid h-8 w-8 flex-none place-items-center rounded-[var(--r-sm)] border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:bg-[var(--surface-sunken)] hover:text-[var(--foreground)]"
          >
            <ChevronLeft aria-hidden className="h-4 w-4" />
          </button>
        )}
        <div aria-live="polite" className="flex-1 text-center text-[14px] font-semibold">
          {formatMonthTitle(y, m, loc)}
        </div>
        {nav === "prev" ? (
          <span aria-hidden className="h-8 w-8 flex-none" />
        ) : (
          <button
            type="button"
            aria-label={t("picker.nextMonth")}
            onClick={() => (onNavigate ? onNavigate(1) : setFocused(addMonths(focused, 1)))}
            className="grid h-8 w-8 flex-none place-items-center rounded-[var(--r-sm)] border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:bg-[var(--surface-sunken)] hover:text-[var(--foreground)]"
          >
            <ChevronRight aria-hidden className="h-4 w-4" />
          </button>
        )}
      </div>

      <div role="grid" aria-label={formatMonthTitle(y, m, loc)} className="grid grid-cols-7 gap-y-[2px]">
        <div role="row" className="contents">
          {WEEKDAYS_SHORT[loc].map((w, i) => (
            <div
              key={w}
              role="columnheader"
              className={cn(
                "grid h-[26px] place-items-center text-[12px] font-semibold",
                i === 0 ? "text-[var(--danger)]" : "text-[var(--muted)]",
              )}
            >
              {w}
            </div>
          ))}
        </div>
        {Array.from({ length: 6 }, (_, row) => (
          <div role="row" key={row} className="contents">
            {grid.slice(row * 7, row * 7 + 7).map((c) => {
              const disabled = !withinRange(c.iso, min, max);
              const isStart = hasRange && c.iso === rangeStart;
              const isEnd = hasRange && c.iso === rangeEnd;
              const isSingle = !hasRange && value === c.iso;
              const band = hasRange && c.iso >= rangeStart! && c.iso <= rangeEnd!;
              const selected = isSingle || isStart || isEnd;
              return (
                <div
                  role="gridcell"
                  key={c.iso}
                  aria-selected={selected || undefined}
                  className={cn(
                    "grid h-9 place-items-center",
                    band && "bg-[var(--accent-subtle)]",
                    band && isStart && "rounded-l-full",
                    band && isEnd && "rounded-r-full",
                  )}
                >
                  <button
                    type="button"
                    ref={(el) => {
                      if (el) dayRefs.current.set(c.iso, el);
                      else dayRefs.current.delete(c.iso);
                    }}
                    tabIndex={c.iso === focused ? 0 : -1}
                    disabled={disabled}
                    aria-label={formatDateLong(c.iso, loc)}
                    aria-current={c.iso === today ? "date" : undefined}
                    onFocus={() => {
                      if (c.iso !== focused) setFocused(c.iso);
                    }}
                    onClick={() => onSelect(c.iso)}
                    className={cn(
                      "wc-cal-day relative grid h-9 w-9 place-items-center rounded-full text-[13px] tabular-nums transition-colors duration-[var(--dur-1)]",
                      c.outside && !selected && "text-[var(--faint)]",
                      !selected && !disabled && "hover:bg-[var(--surface-sunken)]",
                      disabled && "cursor-not-allowed text-[var(--faint)] opacity-50",
                      (isSingle || isEnd) && "wc-cal-day-solid",
                      isStart && "wc-cal-day-start",
                    )}
                  >
                    {c.day}
                    {c.iso === today && !selected ? (
                      <span aria-hidden className="absolute bottom-[4px] h-[4px] w-[4px] rounded-full bg-[var(--accent)]" />
                    ) : null}
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
