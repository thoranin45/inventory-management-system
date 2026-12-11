"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * UI pack 3: an on/off switch (role="switch"), for settings that take effect
 * at once, such as scan sounds. The whole row (label + track) is the button,
 * so the label is the switch's accessible name and a big touch target.
 */
export function Switch({
  checked,
  onCheckedChange,
  label,
  description,
  disabled,
  className,
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  label: React.ReactNode;
  description?: React.ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  const descId = React.useId();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-describedby={description ? descId : undefined}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "flex w-full items-center justify-between gap-3 rounded-[var(--r-sm)] py-1 text-left disabled:opacity-50",
        className,
      )}
    >
      <span className="flex min-w-0 flex-col">
        <span className="text-[13px] font-medium text-[var(--foreground)]">{label}</span>
        {description ? (
          <span id={descId} className="text-[12px] text-[var(--muted)]">
            {description}
          </span>
        ) : null}
      </span>
      <span
        aria-hidden
        data-state={checked ? "on" : "off"}
        className={cn(
          "relative inline-flex h-[22px] w-[38px] flex-none items-center rounded-full transition-colors duration-200 motion-reduce:transition-none",
          checked ? "bg-[var(--accent)]" : "bg-[var(--border-strong)]",
        )}
      >
        <span
          className={cn(
            "absolute left-[3px] h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200 motion-reduce:transition-none",
            checked ? "translate-x-4" : "translate-x-0",
          )}
        />
      </span>
    </button>
  );
}
