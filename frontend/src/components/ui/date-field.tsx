"use client";

import * as React from "react";

import { formatDisplayDate, isIsoDate } from "@/lib/business-date";
import { useI18n } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { DateInput } from "./date-input";

/**
 * Concept B date field (decision D-R4-8), UI pack 2: a label, the typed date
 * input with its Thai/English calendar (DateInput), and the chosen date
 * written out under it ("30 ก.ย. 2570" / "30 Sep 2027"). The value is always
 * a Gregorian ISO `YYYY-MM-DD` date (or ""), exactly what the backend already
 * receives; a Buddhist-era year typed in either form becomes Gregorian.
 */
export function DateField({
  id,
  label,
  value,
  onChange,
  max,
  min,
  className,
  describedBy,
  invalid,
}: {
  id: string;
  label: React.ReactNode;
  value: string;
  onChange: (iso: string) => void;
  max?: string;
  min?: string;
  className?: string;
  describedBy?: string;
  invalid?: boolean;
}) {
  const { locale } = useI18n();
  const hintId = `${id}-local`;
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <label htmlFor={id} className="text-[12px] text-[var(--muted)]">
        {label}
      </label>
      <DateInput
        id={id}
        value={value}
        onChange={onChange}
        min={min}
        max={max}
        invalid={invalid}
        describedBy={[hintId, describedBy].filter(Boolean).join(" ")}
      />
      <span id={hintId} className="text-[12px] text-[var(--muted)]" aria-live="polite">
        {isIsoDate(value) ? formatDisplayDate(value, locale) : " "}
      </span>
    </div>
  );
}
