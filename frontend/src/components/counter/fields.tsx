"use client";

import * as React from "react";
import type { LucideIcon } from "lucide-react";

import { CASH_TYPED } from "@/lib/counter-bill";
import { cn } from "@/lib/utils";
import { FIELD } from "./parts";

/** Two choices side by side; the highlight glides to the one that is chosen. */
export function Toggle<K extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: K;
  options: readonly [{ key: K; label: string; icon?: LucideIcon }, { key: K; label: string; icon?: LucideIcon }];
  onChange: (key: K) => void;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn("relative grid flex-none grid-cols-2 rounded-[var(--r-lg)] bg-[var(--surface-sunken)] p-1", className)}>
      <span
        aria-hidden
        className={cn(
          "absolute inset-y-1 left-1 w-[calc(50%-0.25rem)] rounded-[var(--r-md)] border border-[var(--accent)] bg-[var(--surface)] transition-transform duration-300 ease-[var(--ease-out-soft)]",
          value === options[1].key && "translate-x-full",
        )}
      />
      {options.map(({ key, label: name, icon: Icon }) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className={cn(
            "relative flex h-12 items-center justify-center gap-2 rounded-[var(--r-md)] px-2 font-semibold transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-[var(--focus)]",
            value === key ? "text-[var(--accent)]" : "text-[var(--muted)] hover:text-[var(--foreground)]",
          )}
        >
          {Icon ? <Icon aria-hidden className="h-5 w-5" /> : null}
          {name}
        </button>
      ))}
    </div>
  );
}

/** An amount in baht: figures only, at most two behind the point. */
export function MoneyField({
  label,
  value,
  onValue,
  ...input
}: { label: string; value: string; onValue: (value: string) => void } & Omit<React.ComponentProps<"input">, "value" | "onChange">) {
  const id = React.useId();
  return (
    <div className="relative">
      <label htmlFor={id} className="pointer-events-none absolute inset-y-0 left-4 flex items-center font-medium">
        {label}
      </label>
      <input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        placeholder="0"
        value={value}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          const next = e.currentTarget.value.replaceAll(",", "");
          if (CASH_TYPED.test(next)) onValue(next);
        }}
        {...input}
        className={cn(FIELD, "tnum pl-[45%] text-right text-[1.5rem] font-semibold", input.className)}
      />
    </div>
  );
}
