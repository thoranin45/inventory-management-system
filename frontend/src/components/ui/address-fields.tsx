"use client";

import * as React from "react";

import { useT } from "@/lib/i18n/client";
import {
  composeAddress,
  preloadAddressData,
  searchThaiAddress,
  type AddressPartName,
  type AddressPartsValue,
  type AddressStyle,
  type AddressSuggestion,
} from "@/lib/thai-address";
import { cn } from "@/lib/utils";

/**
 * UI pack 3b: one address as separate fields. Typing a subdistrict or a
 * postal code offers matching areas from the Thai address dataset; picking
 * one fills subdistrict, district, province and postal code. Every field
 * stays editable free text. A line under the fields shows how the address
 * will print on documents.
 */

const inputCls =
  "min-h-11 w-full rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[13px] outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)] disabled:opacity-70";

const labelCls = "text-[12px] font-semibold text-[var(--muted)]";

function SuggestInput({
  id,
  value,
  onText,
  onPick,
  disabled,
  numeric,
  suggest,
  invalid,
  describedBy,
}: {
  id: string;
  value: string;
  onText: (v: string) => void;
  onPick: (s: AddressSuggestion) => void;
  disabled?: boolean;
  numeric?: boolean;
  suggest: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  const t = useT();
  const listId = `${id}-list`;
  const [options, setOptions] = React.useState<AddressSuggestion[]>([]);
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const [typed, setTyped] = React.useState<string | null>(null);

  // Search only after the user types (never for a value loaded from the server).
  React.useEffect(() => {
    if (!suggest || typed === null) return;
    let live = true;
    const timer = window.setTimeout(() => {
      searchThaiAddress(typed)
        .then((found) => {
          if (!live) return;
          setOptions(found);
          setActive(0);
          setOpen(found.length > 0);
        })
        .catch(() => {
          if (live) setOpen(false);
        });
    }, 120);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [typed, suggest]);

  // Keep the open list and its highlighted option on screen: the form may sit
  // in a scrolling drawer, and the list itself scrolls past eight options.
  const listRef = React.useRef<HTMLUListElement>(null);
  React.useEffect(() => {
    if (open) listRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [open]);
  React.useEffect(() => {
    // Scroll only the list itself here: a second scrollIntoView would stop the
    // page's smooth scroll above before the list is fully on screen.
    const list = listRef.current;
    const item = list?.querySelector<HTMLElement>(`[id="${listId}-${active}"]`);
    if (!open || !list || !item) return;
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
  }, [open, active, listId]);

  const pick = (s: AddressSuggestion) => {
    onPick(s);
    setOpen(false);
    setTyped(null);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, options.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      if (options[active]) {
        e.preventDefault();
        pick(options[active]);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // close the list, not the drawer around the form
      setOpen(false);
    }
  };

  // The list is positioned against the grid around the four area fields (not
  // this field), so it spans both columns and area names fit on one line.
  return (
    <div>
      <input
        id={id}
        role={suggest ? "combobox" : undefined}
        aria-autocomplete={suggest ? "list" : undefined}
        aria-expanded={suggest ? open : undefined}
        aria-controls={suggest ? listId : undefined}
        aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        autoComplete="off"
        inputMode={numeric ? "numeric" : undefined}
        className={inputCls}
        disabled={disabled}
        value={value}
        onFocus={suggest ? preloadAddressData : undefined}
        onChange={(e) => {
          onText(e.currentTarget.value);
          if (suggest) setTyped(e.currentTarget.value);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => setOpen(false)}
      />
      {suggest && open ? (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={t("address.suggestions")}
          className="absolute inset-x-0 z-30 mt-1 max-h-[264px] overflow-y-auto rounded-[var(--r-sm)] border border-[var(--border)] bg-[var(--surface)] p-1 shadow-[0_8px_24px_rgba(15,23,42,.12)]"
        >
          {options.map((s, i) => (
            <li
              key={`${s.subdistrict}|${s.district}|${s.province}|${s.postal_code}`}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              // mousedown, not click: the input's blur would close the list first
              onMouseDown={(e) => {
                e.preventDefault();
                pick(s);
              }}
              onMouseEnter={() => setActive(i)}
              className={cn(
                "flex cursor-pointer items-baseline justify-between gap-3 rounded-[6px] px-2 py-[7px] text-[13px]",
                i === active ? "bg-[var(--accent-subtle)]" : "",
              )}
            >
              <span className="min-w-0">
                <span className="font-medium">{s.subdistrict}</span>
                <span className="text-[var(--muted)]">
                  {" · "}
                  {s.district}
                  {" · "}
                  {s.province}
                </span>
              </span>
              <span className="mono flex-none text-[12px] text-[var(--muted)]">{s.postal_code}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function AddressFields({
  idPrefix,
  legend,
  hint,
  value,
  onChange,
  errors = {},
  disabled,
  style = "auto",
  suggest = true,
  action,
}: {
  /** element id prefix, e.g. "md-customer-address" */
  idPrefix: string;
  legend: string;
  hint?: string;
  value: AddressPartsValue;
  onChange: (next: AddressPartsValue) => void;
  /** translated messages per part */
  errors?: Partial<Record<AddressPartName, string>>;
  disabled?: boolean;
  /** how the preview prints (the server uses the same rule) */
  style?: AddressStyle;
  /** offer Thai area suggestions while typing */
  suggest?: boolean;
  /** extra control under the legend, e.g. "fill from the Thai address" */
  action?: React.ReactNode;
}) {
  const t = useT();
  const set = (name: AddressPartName, v: string) => onChange({ ...value, [name]: v });
  const fill = (s: AddressSuggestion) =>
    onChange({ ...value, subdistrict: s.subdistrict, district: s.district, province: s.province, postal_code: s.postal_code });
  const printed = composeAddress(value, style);
  const hintId = `${idPrefix}-hint`;
  const id = (name: AddressPartName) => `${idPrefix}-${name}`;
  const err = (name: AddressPartName) =>
    errors[name] ? (
      <span id={`${id(name)}-error`} className="text-[11px] text-[var(--danger)]">
        {errors[name]}
      </span>
    ) : null;
  const described = (name: AddressPartName) =>
    [errors[name] ? `${id(name)}-error` : null, suggest || hint ? hintId : null].filter(Boolean).join(" ") || undefined;

  return (
    <fieldset className="flex min-w-0 flex-col gap-3 rounded-[var(--r-sm)] border border-[var(--border)] p-3" disabled={disabled}>
      <legend className="px-1 text-[12px] font-semibold text-[var(--muted)]">{legend}</legend>
      {hint || suggest ? (
        <p id={hintId} className="-mt-1 text-[11px] text-[var(--faint)]">
          {[hint, suggest ? t("address.suggestHint") : null].filter(Boolean).join(" ")}
        </p>
      ) : null}
      {action}
      <label className="flex flex-col gap-1" htmlFor={id("line")}>
        <span className={labelCls}>{t("address.line")}</span>
        <textarea
          id={id("line")}
          rows={2}
          className={`${inputCls} min-h-[56px] py-2`}
          placeholder={t("address.linePlaceholder")}
          autoComplete="off"
          aria-invalid={errors.line ? true : undefined}
          aria-describedby={errors.line ? `${id("line")}-error` : undefined}
          value={value.line}
          onChange={(e) => set("line", e.currentTarget.value)}
        />
        {err("line")}
      </label>
      <div className="relative grid gap-3 sm:grid-cols-2">
        <label className="flex min-w-0 flex-col gap-1" htmlFor={id("subdistrict")}>
          <span className={labelCls}>{t("address.subdistrict")}</span>
          <SuggestInput
            id={id("subdistrict")}
            value={value.subdistrict}
            onText={(v) => set("subdistrict", v)}
            onPick={fill}
            disabled={disabled}
            suggest={suggest}
            invalid={!!errors.subdistrict}
            describedBy={described("subdistrict")}
          />
          {err("subdistrict")}
        </label>
        <label className="flex min-w-0 flex-col gap-1" htmlFor={id("district")}>
          <span className={labelCls}>{t("address.district")}</span>
          <input
            id={id("district")}
            autoComplete="off"
            className={inputCls}
            aria-invalid={errors.district ? true : undefined}
            value={value.district}
            onChange={(e) => set("district", e.currentTarget.value)}
          />
          {err("district")}
        </label>
        <label className="flex min-w-0 flex-col gap-1" htmlFor={id("province")}>
          <span className={labelCls}>{t("address.province")}</span>
          <input
            id={id("province")}
            autoComplete="off"
            className={inputCls}
            aria-invalid={errors.province ? true : undefined}
            value={value.province}
            onChange={(e) => set("province", e.currentTarget.value)}
          />
          {err("province")}
        </label>
        <label className="flex min-w-0 flex-col gap-1" htmlFor={id("postal_code")}>
          <span className={labelCls}>{t("address.postalCode")}</span>
          <SuggestInput
            id={id("postal_code")}
            value={value.postal_code}
            onText={(v) => set("postal_code", v)}
            onPick={fill}
            disabled={disabled}
            numeric
            suggest={suggest}
            invalid={!!errors.postal_code}
            describedBy={described("postal_code")}
          />
          {err("postal_code")}
        </label>
      </div>
      {printed ? (
        <p className="text-[12px] text-[var(--muted)]" data-testid="address-prints-as">
          <span className="font-semibold">{t("address.printsAs")}</span> {printed}
        </p>
      ) : null}
    </fieldset>
  );
}
