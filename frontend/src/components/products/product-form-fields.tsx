"use client";

import * as React from "react";

import { Combobox, type ComboboxItem } from "@/components/ui/combobox";
import { brandHooks, unitHooks, useAllCategories } from "@/lib/query/master-data";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { cn } from "@/lib/utils";

export const productInputCls =
  "min-h-11 w-full rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[13px] tabular-nums outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]";

export function ProductField({
  label,
  htmlFor,
  error,
  hint,
  required,
  children,
}: {
  label: string;
  htmlFor?: string;
  error?: string;
  hint?: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1" htmlFor={htmlFor}>
      <span className="text-[12px] font-semibold text-[var(--muted)]">
        {label}
        {required ? <span className="text-[var(--danger)]"> *</span> : null}
      </span>
      {children}
      {hint && !error ? <span className="text-[11px] text-[var(--faint)]">{hint}</span> : null}
      {error ? <span className="text-[11px] text-[var(--danger)]">{error}</span> : null}
    </label>
  );
}

/** The choice that takes a value away again; the combobox itself can only replace one. */
const NONE_ID = 0;

function withNone(items: ComboboxItem[], hasValue: boolean, label: string): ComboboxItem[] {
  return hasValue ? [{ id: NONE_ID, label }, ...items] : items;
}

const chosenId = (item: ComboboxItem | null) => (item && item.id !== NONE_ID ? item.id : null);

/** Category selector backed by the real backend list (never hard-coded IDs). */
export function CategoryPicker({
  value,
  onChange,
  error,
}: {
  value: number | null;
  onChange: (id: number | null) => void;
  error?: string;
}) {
  const tr = useT();
  const { data: categories = [], isLoading } = useAllCategories();
  const [term, setTerm] = React.useState("");

  const items: ComboboxItem[] = React.useMemo(() => {
    const t = term.trim().toLowerCase();
    return categories
      .filter((c) => !t || c.category_name.toLowerCase().includes(t))
      .map((c) => ({ id: c.id, label: c.category_name }));
  }, [categories, term]);

  const selected = value != null ? categories.find((c) => c.id === value) ?? null : null;

  return (
    <ProductField
      label={tr("product.category")}
      htmlFor="pf-category"
      error={error}
      hint={categories.length === 0 && !isLoading ? tr("product.noCategoriesHint") : tr("product.optional")}
    >
      <Combobox
        id="pf-category"
        ariaLabel={tr("product.searchCategories")}
        value={selected ? { id: selected.id, label: selected.category_name } : null}
        onChange={(item) => onChange(chosenId(item))}
        onSearch={setTerm}
        items={withNone(items, selected != null, tr("product.chooseNone"))}
        loading={isLoading}
        placeholder={tr("product.searchCategoriesPlaceholder")}
        emptyText={categories.length === 0 ? tr("product.noCategoriesExist") : tr("product.noCategoriesMatch")}
      />
    </ProductField>
  );
}

/** Unit or brand selector, backed by the lists on their own pages. */
export function NamePicker({
  kind,
  value,
  currentName,
  onChange,
  error,
}: {
  kind: "unit" | "brand";
  value: number | null;
  /** The saved product's own unit or brand name, in case it is past the first 100 the list loads. */
  currentName?: string | null;
  onChange: (id: number | null) => void;
  error?: string;
}) {
  const t = useT();
  const { data: rows = [], isLoading } = (kind === "unit" ? unitHooks : brandHooks).useAll();
  const [term, setTerm] = React.useState("");
  const wanted = term.trim().toLowerCase();
  const items: ComboboxItem[] = rows.filter((r) => r.name.toLowerCase().includes(wanted)).map((r) => ({ id: r.id, label: r.name }));
  const name = value == null ? null : (rows.find((r) => r.id === value)?.name ?? currentName ?? null);
  const none = rows.length === 0 && !isLoading;
  return (
    <ProductField
      label={t(kind === "unit" ? "product.unit" : "product.brand")}
      htmlFor={`pf-${kind}`}
      error={error}
      hint={none ? t(kind === "unit" ? "product.noUnitsHint" : "product.noBrandsHint") : t("product.optional")}
    >
      <Combobox
        id={`pf-${kind}`}
        ariaLabel={t(kind === "unit" ? "product.searchUnits" : "product.searchBrands")}
        value={value != null && name ? { id: value, label: name } : null}
        onChange={(item) => onChange(chosenId(item))}
        onSearch={setTerm}
        items={withNone(items, value != null, t("product.chooseNone"))}
        loading={isLoading}
        placeholder={t(kind === "unit" ? "product.searchUnits" : "product.searchBrands")}
        emptyText={t(none ? "product.nothingYet" : "product.nothingMatches")}
      />
    </ProductField>
  );
}

type TrackingMode = "none" | "batch" | "expiry";

const TRACKING_MODES: { mode: TrackingMode; title: MessageKey; body: MessageKey; example: MessageKey }[] = [
  { mode: "none", title: "product.trackModeNone", body: "product.trackModeNoneBody", example: "product.trackModeNoneExample" },
  { mode: "batch", title: "product.trackModeBatch", body: "product.trackModeBatchBody", example: "product.trackModeBatchExample" },
  { mode: "expiry", title: "product.trackModeExpiry", body: "product.trackModeExpiryBody", example: "product.trackModeExpiryExample" },
];

/**
 * Stock tracking as three choice cards (UI pack 3, canvas "Product"): no lots,
 * lots, or lots with expiry dates. These are the only legal combinations
 * (backend rule: `track_expiry` needs `track_batch`), so "expiry without lots"
 * cannot be chosen at all. `onChange` still reports the two flags.
 */
export function TrackingFields({
  trackBatch,
  trackExpiry,
  onChange,
  disabled,
  disabledReason,
  error,
}: {
  trackBatch: boolean;
  trackExpiry: boolean;
  onChange: (next: { track_batch: boolean; track_expiry: boolean }) => void;
  disabled?: boolean;
  disabledReason?: string;
  error?: string;
}) {
  const t = useT();
  const current: TrackingMode = !trackBatch ? "none" : trackExpiry ? "expiry" : "batch";
  return (
    <fieldset className="flex flex-col gap-2" aria-describedby={disabled && disabledReason ? "pf-tracking-locked" : undefined}>
      <legend className="mb-1 text-[12px] font-semibold text-[var(--muted)]">{t("product.trackingMode")}</legend>
      {TRACKING_MODES.map(({ mode, title, body, example }) => (
        <label
          key={mode}
          className={cn(
            "flex items-start gap-3 rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-3 text-[12.5px] transition-colors duration-[var(--dur-2)]",
            "has-[:checked]:border-[var(--accent)] has-[:checked]:bg-[var(--accent-subtle)]",
            "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--focus)]",
            disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:border-[var(--border-strong)]",
          )}
        >
          <input
            type="radio"
            name="pf-tracking"
            id={`pf-track-${mode}`}
            value={mode}
            className="mt-[2px] h-4 w-4 flex-none accent-[var(--primary)] focus-visible:outline-none"
            aria-labelledby={`pf-track-${mode}-title`}
            aria-describedby={`pf-track-${mode}-body pf-track-${mode}-example`}
            checked={current === mode}
            disabled={disabled}
            onChange={() => onChange({ track_batch: mode !== "none", track_expiry: mode === "expiry" })}
          />
          <span className="min-w-0">
            <span id={`pf-track-${mode}-title`} className="block font-semibold text-[var(--foreground)]">
              {t(title)}
            </span>
            <span id={`pf-track-${mode}-body`} className="block text-[11.5px] text-[var(--muted)]">
              {t(body)}
            </span>
            <span id={`pf-track-${mode}-example`} className="mt-1 block text-[11px] text-[var(--faint)]">
              {t(example)}
            </span>
          </span>
        </label>
      ))}
      {disabled && disabledReason ? (
        <p id="pf-tracking-locked" className="px-1 text-[11px] text-[var(--warning)]">
          {disabledReason}
        </p>
      ) : null}
      {error ? <p className="px-1 text-[11px] text-[var(--danger)]">{error}</p> : null}
    </fieldset>
  );
}
