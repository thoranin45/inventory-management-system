"use client";

import * as React from "react";
import * as Popover from "@radix-ui/react-popover";
import { CalendarDays } from "lucide-react";

import { businessToday, formatDisplayDate, isIsoDate } from "@/lib/business-date";
import { formatDateText, parseDateText, withinRange, type Locale } from "@/lib/date-text";
import { useI18n } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { Calendar } from "./calendar";

export const DATE_INPUT_FIELD_CLS =
  "wc-field flex h-10 w-full items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--surface)] pl-3 pr-1 text-[13px]";

/**
 * UI pack 2 date field: replaces the browser's date input (which showed
 * mm/dd/yyyy and a Gregorian picker inside the Thai UI).
 *
 *  - The user types `dd/mm/yyyy` (Buddhist-era year in Thai; ISO
 *    `yyyy-mm-dd` also works) or picks from the calendar button.
 *  - The value in and out is always a Gregorian ISO `YYYY-MM-DD` or "" —
 *    what the forms and the API already use. A typed date that does not exist
 *    gives "" (like the native input) and a visible message.
 *  - min / max disable days in the calendar and flag a typed date outside them.
 */
export function DateInput({
  id,
  value,
  onChange,
  onBlur,
  min,
  max,
  invalid,
  describedBy,
  disabled,
  className,
  ariaLabel,
  name,
  rangeStart,
  rangeEnd,
  compact,
  presets,
}: {
  id: string;
  value: string;
  onChange: (iso: string) => void;
  onBlur?: () => void;
  min?: string;
  max?: string;
  invalid?: boolean;
  describedBy?: string;
  disabled?: boolean;
  className?: string;
  /** when there is no visible <label htmlFor={id}> */
  ariaLabel?: string;
  name?: string;
  /** for a from/to pair: both ends, so the calendar draws the chosen range */
  rangeStart?: string;
  rangeEnd?: string;
  /** filter-bar size: 36px high like the bar's other controls */
  compact?: boolean;
  /** UI pack 3: one-click dates shown beside the calendar, e.g. period ends */
  presets?: { label: string; iso: string }[];
}) {
  const { locale, t } = useI18n();
  const loc = locale as Locale;
  const [text, setText] = React.useState(() => formatDateText(value, loc));
  const [problem, setProblem] = React.useState<"invalid" | "range" | null>(null);
  const [open, setOpen] = React.useState(false);
  const msgId = `${id}-msg`;

  // Follow outside changes (reset, presets, language switch) unless the text
  // already means the same date (keeps what the user is typing untouched).
  const [seen, setSeen] = React.useState({ value, loc });
  if (seen.value !== value || seen.loc !== loc) {
    setSeen({ value, loc });
    const parsed = parseDateText(text);
    // a partial or invalid text stands for "" — keep it while the user types
    const same = parsed.kind === "date" ? parsed.iso === value : value === "";
    if (!same || seen.loc !== loc) {
      setText(formatDateText(value, loc));
      setProblem(null);
    }
  }

  const commitText = (next: string) => {
    setText(next);
    const parsed = parseDateText(next);
    if (parsed.kind === "date") {
      setProblem(withinRange(parsed.iso, min, max) ? null : "range");
      if (parsed.iso !== value) onChange(parsed.iso);
    } else {
      // while typing a partial date the value is "", like the native input
      setProblem(null);
      if (value !== "") onChange("");
    }
  };

  const finish = () => {
    const parsed = parseDateText(text);
    if (parsed.kind === "date") setText(formatDateText(parsed.iso, loc));
    else if (parsed.kind === "invalid") setProblem("invalid");
    onBlur?.();
  };

  const pick = (iso: string) => {
    setText(formatDateText(iso, loc));
    setProblem(null);
    if (iso !== value) onChange(iso);
    setOpen(false);
  };

  const showProblem = problem !== null;
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Anchor asChild>
          <div className={cn(DATE_INPUT_FIELD_CLS, compact && "h-9 text-[12.5px]", disabled && "opacity-60")} data-invalid={invalid || showProblem || undefined}>
            <input
              id={id}
              name={name}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              disabled={disabled}
              placeholder={t("picker.datePlaceholder")}
              aria-label={ariaLabel}
              aria-invalid={invalid || showProblem || undefined}
              aria-describedby={[showProblem ? msgId : null, describedBy].filter(Boolean).join(" ") || undefined}
              className="wc-bare-input h-full min-w-0 flex-1 bg-transparent tabular-nums outline-none"
              value={text}
              onChange={(e) => commitText(e.currentTarget.value)}
              onBlur={finish}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" && e.altKey) {
                  e.preventDefault();
                  setOpen(true);
                }
              }}
            />
            <Popover.Trigger asChild>
              <button
                type="button"
                disabled={disabled}
                aria-label={t("picker.openCalendar")}
                className="grid h-8 w-8 flex-none place-items-center rounded-[var(--r-sm)] text-[var(--muted)] hover:bg-[var(--surface-sunken)] hover:text-[var(--foreground)]"
              >
                <CalendarDays aria-hidden className="h-4 w-4" />
              </button>
            </Popover.Trigger>
          </div>
        </Popover.Anchor>
        <Popover.Portal>
          <Popover.Content
            align="start"
            sideOffset={6}
            collisionPadding={8}
            className="wc-popover wc-menu z-[95] flex flex-col gap-2 p-3"
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            <div className="flex gap-3">
              {presets?.length ? (
                <div
                  role="group"
                  aria-label={t("picker.presets")}
                  className="flex w-[148px] flex-none flex-col gap-1 border-r border-[var(--border)] pr-3"
                >
                  {presets.map((p) => {
                    const chosen = p.iso === value;
                    return (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => pick(p.iso)}
                        disabled={!withinRange(p.iso, min, max)}
                        aria-pressed={chosen}
                        className={cn(
                          "flex flex-col items-start rounded-[var(--r-sm)] px-2 py-[6px] text-left hover:bg-[var(--surface-sunken)] disabled:opacity-40",
                          chosen && "bg-[var(--accent-subtle)] hover:bg-[var(--accent-subtle)]",
                        )}
                      >
                        <span className={cn("text-[12.5px] font-semibold", chosen && "text-[var(--accent)]")}>{p.label}</span>
                        <span className="text-[11.5px] tabular-nums text-[var(--muted)]">{formatDisplayDate(p.iso, loc)}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
              <Calendar
                value={isIsoDate(value) ? value : undefined}
                rangeStart={rangeStart && isIsoDate(rangeStart) ? rangeStart : undefined}
                rangeEnd={rangeEnd && isIsoDate(rangeEnd) ? rangeEnd : undefined}
                min={min}
                max={max}
                onSelect={pick}
                autoFocus
              />
            </div>
            <div className="flex items-center gap-2 border-t border-[var(--border)] pt-2">
              <button
                type="button"
                onClick={() => pick(businessToday())}
                disabled={!withinRange(businessToday(), min, max)}
                className="h-8 rounded-[var(--r-sm)] px-3 text-[12.5px] font-semibold text-[var(--accent)] hover:bg-[var(--accent-subtle)] disabled:opacity-40"
              >
                {t("picker.today")}
              </button>
              <span className="flex-1" />
              <button
                type="button"
                onClick={() => {
                  setText("");
                  setProblem(null);
                  if (value !== "") onChange("");
                  setOpen(false);
                }}
                className="h-8 rounded-[var(--r-sm)] px-3 text-[12.5px] text-[var(--muted)] hover:bg-[var(--surface-sunken)]"
              >
                {t("picker.clear")}
              </button>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {showProblem ? (
        <span id={msgId} role="alert" className="text-[12px] text-[var(--danger)]">
          {problem === "range" ? t("picker.outOfRange") : t("picker.invalidDate")}
        </span>
      ) : null}
    </div>
  );
}
