"use client";

import * as React from "react";
import * as Popover from "@radix-ui/react-popover";
import { CalendarRange } from "lucide-react";

import { businessToday, isIsoDate } from "@/lib/business-date";
import {
  RANGE_PRESET_KEYS,
  formatRangeText,
  parseRangeText,
  rangeDays,
  rangePreset,
  type RangePresetKey,
} from "@/lib/date-range";
import { addMonths, withinRange, type Locale } from "@/lib/date-text";
import { useI18n } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { cn } from "@/lib/utils";
import { Calendar } from "./calendar";
import { DATE_INPUT_FIELD_CLS } from "./date-input";

const PRESET_LABEL: Record<RangePresetKey, MessageKey> = {
  today: "picker.rangeToday",
  last7: "picker.rangeLast7",
  last30: "picker.rangeLast30",
  thisMonth: "picker.rangeThisMonth",
  lastMonth: "picker.rangeLastMonth",
  thisQuarter: "picker.rangeThisQuarter",
  thisYear: "picker.rangeThisYear",
};

export type DateRange = { from: string; to: string };

/**
 * UI pack 3c (canvas board 22): one field for a date range instead of a
 * "from" and a "to" field. The field shows "01/12/2569 – 12/12/2569" and the
 * number of days; it opens a two-month calendar with one-click presets.
 * Pick the first day, then the last (in either order); or type the range.
 *
 *  - Values in and out are Gregorian ISO dates; "" is an open end.
 *  - `required`: both ends must stay set (no Clear; a bad text is undone).
 *    Without it an end may be empty, as the ledger and reports allow.
 *  - min / max disable days and presets outside them.
 */
export function DateRangeInput({
  id,
  from,
  to,
  onChange,
  min,
  max,
  required,
  compact,
  className,
  describedBy,
  invalid,
}: {
  id: string;
  from: string;
  to: string;
  onChange: (range: DateRange) => void;
  min?: string;
  max?: string;
  required?: boolean;
  compact?: boolean;
  className?: string;
  describedBy?: string;
  invalid?: boolean;
}) {
  const { locale, t } = useI18n();
  const loc = locale as Locale;
  const shown = formatRangeText(from, to, loc);
  const [text, setText] = React.useState(shown);
  const [problem, setProblem] = React.useState<"invalid" | "range" | null>(null);
  const [open, setOpen] = React.useState(false);
  // the first day picked in the calendar, waiting for the second
  const [pending, setPending] = React.useState<string | null>(null);
  // the right-hand month of the two shown (any day in it)
  const [view, setView] = React.useState(() => to || from || businessToday());
  const msgId = `${id}-msg`;

  // Follow outside changes (presets, URL, language) unless the text already says the same range.
  const [seen, setSeen] = React.useState({ from, to, loc });
  if (seen.from !== from || seen.to !== to || seen.loc !== loc) {
    setSeen({ from, to, loc });
    const parsed = parseRangeText(text);
    const same = parsed.kind === "range" ? parsed.from === from && parsed.to === to : !from && !to;
    if (!same || seen.loc !== loc) {
      setText(shown);
      setProblem(null);
    }
  }

  const inBounds = (iso: string) => withinRange(iso, min, max);

  const commit = (next: DateRange) => {
    setText(formatRangeText(next.from, next.to, loc));
    setProblem(null);
    if (next.from !== from || next.to !== to) onChange(next);
  };

  // Typing: a complete, valid range applies at once; anything else waits for blur.
  const onType = (next: string) => {
    setText(next);
    const parsed = parseRangeText(next);
    if (parsed.kind !== "range") return;
    if (required && (!parsed.from || !parsed.to)) return;
    if ((parsed.from && !inBounds(parsed.from)) || (parsed.to && !inBounds(parsed.to))) return;
    setProblem(null);
    if (parsed.from !== from || parsed.to !== to) onChange({ from: parsed.from, to: parsed.to });
  };

  const finish = () => {
    const parsed = parseRangeText(text);
    if (parsed.kind === "empty") {
      if (required) {
        setText(shown);
        setProblem(null);
      } else commit({ from: "", to: "" });
      return;
    }
    if (parsed.kind === "invalid" || (required && (!parsed.from || !parsed.to))) {
      setProblem("invalid");
      return;
    }
    if ((parsed.from && !inBounds(parsed.from)) || (parsed.to && !inBounds(parsed.to))) {
      setProblem("range");
      return;
    }
    commit({ from: parsed.from, to: parsed.to });
  };

  const openChange = (next: boolean) => {
    setOpen(next);
    setPending(null);
    if (next) setView(to || from || businessToday());
  };

  const pickDay = (iso: string) => {
    if (pending === null) {
      setPending(iso);
      return;
    }
    const [a, b] = pending <= iso ? [pending, iso] : [iso, pending];
    setPending(null);
    commit({ from: a, to: b });
    setOpen(false);
  };

  const today = businessToday();
  const leftMonth = addMonths(view, -1);
  const days = from && to && isIsoDate(from) && isIsoDate(to) && from <= to ? rangeDays(from, to) : null;
  const showProblem = problem !== null;
  // while picking, only the first day shows; otherwise the chosen range
  const marks = pending
    ? { value: pending }
    : { rangeStart: from || undefined, rangeEnd: to || undefined, value: from && from === to ? from : undefined };

  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <Popover.Root open={open} onOpenChange={openChange}>
        <Popover.Anchor asChild>
          <div
            className={cn(DATE_INPUT_FIELD_CLS, compact && "h-9 text-[12.5px]")}
            data-invalid={invalid || showProblem || undefined}
          >
            <input
              id={id}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder={t("picker.rangePlaceholder")}
              aria-invalid={invalid || showProblem || undefined}
              aria-describedby={[showProblem ? msgId : null, describedBy].filter(Boolean).join(" ") || undefined}
              className="wc-bare-input h-full min-w-0 flex-1 bg-transparent tabular-nums outline-none"
              value={text}
              onChange={(e) => onType(e.currentTarget.value)}
              onBlur={finish}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  finish();
                } else if (e.key === "ArrowDown" && e.altKey) {
                  e.preventDefault();
                  openChange(true);
                }
              }}
            />
            {days !== null ? (
              <span className="flex-none whitespace-nowrap rounded-full bg-[var(--surface-sunken)] px-2 py-[1px] text-[11.5px] tabular-nums text-[var(--muted)]">
                {t("picker.rangeDays", { count: days })}
              </span>
            ) : null}
            <Popover.Trigger asChild>
              <button
                type="button"
                aria-label={t("picker.openCalendar")}
                className="grid h-8 w-8 flex-none place-items-center rounded-[var(--r-sm)] text-[var(--muted)] hover:bg-[var(--surface-sunken)] hover:text-[var(--foreground)]"
              >
                <CalendarRange aria-hidden className="h-4 w-4" />
              </button>
            </Popover.Trigger>
          </div>
        </Popover.Anchor>
        <Popover.Portal>
          <Popover.Content
            align="start"
            sideOffset={6}
            collisionPadding={8}
            className="wc-popover wc-menu z-[95] flex max-w-[calc(100vw-16px)] flex-col gap-2 p-3"
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            <div className="flex gap-3 max-[767.98px]:flex-col">
              <div
                role="group"
                aria-label={t("picker.presets")}
                className="flex w-[132px] flex-none flex-col gap-1 border-r border-[var(--border)] pr-3 max-[767.98px]:w-auto max-[767.98px]:flex-row max-[767.98px]:flex-wrap max-[767.98px]:border-r-0 max-[767.98px]:pr-0"
              >
                {RANGE_PRESET_KEYS.map((key) => {
                  const [a, b] = rangePreset(key, today);
                  const chosen = a === from && b === to;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        commit({ from: a, to: b });
                        setOpen(false);
                      }}
                      disabled={!inBounds(a) || !inBounds(b)}
                      aria-pressed={chosen}
                      className={cn(
                        "rounded-[var(--r-sm)] px-2 py-[6px] text-left text-[12.5px] font-semibold hover:bg-[var(--surface-sunken)] disabled:opacity-40",
                        chosen && "bg-[var(--accent-subtle)] text-[var(--accent)] hover:bg-[var(--accent-subtle)]",
                      )}
                    >
                      {t(PRESET_LABEL[key])}
                    </button>
                  );
                })}
              </div>
              <div className="flex gap-4">
                <div className="max-[767.98px]:hidden">
                  <Calendar
                    key={`L${leftMonth.slice(0, 7)}`}
                    defaultMonth={leftMonth}
                    nav="prev"
                    onNavigate={(n) => setView(addMonths(view, n))}
                    min={min}
                    max={max}
                    onSelect={pickDay}
                    {...marks}
                  />
                </div>
                <Calendar
                  key={`R${view.slice(0, 7)}`}
                  defaultMonth={view}
                  nav="next"
                  onNavigate={(n) => setView(addMonths(view, n))}
                  min={min}
                  max={max}
                  onSelect={pickDay}
                  autoFocus
                  {...marks}
                />
              </div>
            </div>
            <div className="flex items-center gap-2 border-t border-[var(--border)] pt-2">
              <span className="flex-1 text-[12px] text-[var(--muted)]" aria-live="polite">
                {pending ? t("picker.rangePickEnd") : t("picker.rangePickStart")}
              </span>
              {required ? null : (
                <button
                  type="button"
                  onClick={() => {
                    commit({ from: "", to: "" });
                    setOpen(false);
                  }}
                  className="h-8 rounded-[var(--r-sm)] px-3 text-[12.5px] text-[var(--muted)] hover:bg-[var(--surface-sunken)]"
                >
                  {t("picker.clear")}
                </button>
              )}
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {showProblem ? (
        <span id={msgId} role="alert" className="text-[12px] text-[var(--danger)]">
          {problem === "range" ? t("picker.outOfRange") : t("picker.rangeInvalid")}
        </span>
      ) : null}
    </div>
  );
}
