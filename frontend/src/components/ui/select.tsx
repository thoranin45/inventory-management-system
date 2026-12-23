"use client";

import * as React from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, Search } from "lucide-react";

import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";

export interface SelectOption {
  value: string;
  label: string;
  /** small mono text before the label (a code such as a warehouse or lot) */
  code?: string;
  disabled?: boolean;
}

/** Above this many options the list gets a search box (Owner's canvas note). */
const SEARCH_THRESHOLD = 8;

export const SELECT_TRIGGER_CLS =
  "wc-field flex h-10 w-full min-w-0 items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-left text-[13px] outline-none disabled:cursor-not-allowed disabled:opacity-60";

/**
 * UI pack 2 select: replaces the browser's <select> menu with the soft list
 * from the design canvas. The chosen item is tinted, bold and ticked; the
 * item under the pointer or keyboard is a lighter tint; long lists (more than
 * eight options) get a search box.
 *
 * Accessibility follows the WAI-ARIA select-only combobox: the trigger is a
 * button with role combobox, the list a listbox of options with
 * aria-selected, and aria-activedescendant tracks the active option.
 * Keys: Enter, Space, ArrowDown or ArrowUp open; arrows, Home and End move;
 * typing a letter jumps; Enter or Space picks; Esc closes and returns focus.
 * The value is always the option's string value ("" for the empty choice).
 */
export function Select({
  id,
  value,
  onChange,
  options,
  placeholder,
  prefix,
  ariaLabel,
  invalid,
  disabled,
  className,
  describedBy,
  name,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  /** muted text before the value, for filter bars ("คลัง:") */
  prefix?: string;
  /** when there is no visible <label htmlFor={id}> */
  ariaLabel?: string;
  invalid?: boolean;
  disabled?: boolean;
  className?: string;
  describedBy?: string;
  name?: string;
}) {
  const t = useT();
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [active, setActive] = React.useState(-1);
  const listId = `${id}-list`;
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  const typeahead = React.useRef({ text: "", at: 0 });

  const selected = options.find((o) => o.value === value);
  const searchable = options.length > SEARCH_THRESHOLD;
  const q = query.trim().toLowerCase();
  const shown = q
    ? options.filter((o) => `${o.code ?? ""} ${o.label}`.toLowerCase().includes(q))
    : options;

  const firstEnabled = (from: number, step: 1 | -1) => {
    for (let i = from; i >= 0 && i < shown.length; i += step) if (!shown[i].disabled) return i;
    return -1;
  };

  const openList = () => {
    if (disabled) return;
    setQuery("");
    const idx = options.findIndex((o) => o.value === value);
    setActive(idx >= 0 ? idx : options.findIndex((o) => !o.disabled));
    setOpen(true);
  };

  const choose = (o: SelectOption | undefined) => {
    if (!o || o.disabled) return;
    if (o.value !== value) onChange(o.value);
    setOpen(false);
  };

  React.useEffect(() => {
    if (!open || active < 0) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [open, active]);

  const onListKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => {
        const n = firstEnabled(a + 1, 1);
        return n >= 0 ? n : a;
      });
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => {
        const n = firstEnabled(a - 1, -1);
        return n >= 0 ? n : a;
      });
    } else if (e.key === "Home") {
      e.preventDefault();
      setActive(firstEnabled(0, 1));
    } else if (e.key === "End") {
      e.preventDefault();
      setActive(firstEnabled(shown.length - 1, -1));
    } else if (e.key === "Enter" || (e.key === " " && !searchable)) {
      e.preventDefault();
      choose(shown[active]);
    } else if (e.key === "Tab") {
      setOpen(false);
    } else if (!searchable && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const now = Date.now();
      const ta = typeahead.current;
      ta.text = now - ta.at > 700 ? e.key.toLowerCase() : ta.text + e.key.toLowerCase();
      ta.at = now;
      const hit = shown.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(ta.text));
      if (hit >= 0) setActive(hit);
    }
  };

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => (next ? openList() : setOpen(false))}
    >
      <Popover.Trigger asChild>
        <button
          ref={triggerRef}
          id={id}
          name={name}
          type="button"
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-label={ariaLabel}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          disabled={disabled}
          data-value={value}
          onKeyDown={(e) => {
            if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
              e.preventDefault();
              openList();
            }
          }}
          className={cn(SELECT_TRIGGER_CLS, className)}
        >
          {prefix ? <span className="flex-none text-[var(--muted)]">{prefix}</span> : null}
          <span className={cn("min-w-0 flex-1 truncate", selected ? "font-semibold text-[var(--foreground)]" : "text-[var(--faint)]")}>
            {selected ? (
              <>
                {selected.code ? (
                  <>
                    <span className="mono mr-2 text-[12px] font-normal text-[var(--muted)]">{selected.code}</span>
                    <span className="sr-only">{" · "}</span>
                  </>
                ) : null}
                {selected.label}
              </>
            ) : (
              placeholder ?? t("picker.choose")
            )}
          </span>
          <ChevronDown aria-hidden className={cn("h-4 w-4 flex-none text-[var(--muted)] transition-transform duration-[var(--dur-3)] ease-[var(--ease-out-soft)]", open && "rotate-180")} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className="wc-popover wc-menu z-[95] flex max-h-[min(360px,var(--radix-popover-content-available-height))] min-w-[var(--radix-popover-trigger-width)] flex-col p-[6px]"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (searchable ? listRef.current?.parentElement?.querySelector<HTMLElement>("input") : listRef.current)?.focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            triggerRef.current?.focus();
          }}
          onKeyDown={onListKey}
        >
          {searchable ? (
            <div className="mb-1 flex h-9 flex-none items-center gap-2 border-b border-[var(--border)] px-[10px] text-[var(--muted)]">
              <Search aria-hidden className="h-4 w-4 flex-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.currentTarget.value);
                  setActive(0);
                }}
                placeholder={t("picker.search")}
                aria-label={t("picker.search")}
                aria-controls={listId}
                aria-activedescendant={active >= 0 && shown[active] ? `${listId}-${active}` : undefined}
                className="wc-bare-input min-w-0 flex-1 bg-transparent text-[13px] text-[var(--foreground)] outline-none"
              />
            </div>
          ) : null}
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            tabIndex={searchable ? -1 : 0}
            aria-labelledby={id}
            aria-activedescendant={!searchable && active >= 0 && shown[active] ? `${listId}-${active}` : undefined}
            className="flex min-h-0 flex-col gap-[2px] overflow-y-auto outline-none"
          >
            {shown.length === 0 ? (
              <div className="px-[10px] py-2 text-[13px] text-[var(--faint)]">{t("picker.noMatch")}</div>
            ) : (
              shown.map((o, i) => {
                const isSel = o.value === value;
                return (
                  <div
                    key={o.value}
                    id={`${listId}-${i}`}
                    data-index={i}
                    role="option"
                    aria-selected={isSel}
                    aria-disabled={o.disabled || undefined}
                    onPointerMove={() => !o.disabled && setActive(i)}
                    onClick={() => choose(o)}
                    className={cn(
                      "flex min-h-[38px] cursor-pointer select-none items-center gap-[10px] rounded-[var(--r-sm)] px-[10px] text-[13px] transition-colors duration-[var(--dur-1)]",
                      isSel ? "bg-[var(--accent-subtle)] font-semibold text-[var(--accent)]" : i === active ? "bg-[var(--surface-sunken)]" : "",
                      isSel && i === active && "ring-1 ring-inset ring-[var(--accent)]/30",
                      o.disabled && "cursor-not-allowed opacity-50",
                    )}
                  >
                    {o.code ? (
                      <>
                        <span className="mono flex-none text-[12px] font-normal text-[var(--muted)]">{o.code}</span>
                        {/* read and copied as "CODE · label"; hidden on screen, where the gap separates them */}
                        <span className="sr-only">{" · "}</span>
                      </>
                    ) : null}
                    <span className="min-w-0 flex-1 truncate">{o.label}</span>
                    {isSel ? <Check aria-hidden className="h-4 w-4 flex-none" /> : null}
                  </div>
                );
              })
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
