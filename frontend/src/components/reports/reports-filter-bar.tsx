"use client";

import * as React from "react";
import { X } from "lucide-react";

import { SearchInput } from "@/components/ui/search-input";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Select } from "@/components/ui/select";
import { MOVEMENT_TYPES } from "@/lib/api/schemas/reports";
import { useT } from "@/lib/i18n/client";
import { movementTypeText } from "@/lib/reports/report-copy";
import type { ReportParamKey } from "@/lib/reports/use-report-params";

const fieldCls =
  "h-9 rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[12.5px] tabular-nums outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]";

/** Filter-bar size for the UI pack 2 select (the bar's other controls are 36px). */
const selectCls = "h-9 w-auto min-w-[170px] max-w-[260px] text-[12.5px]";

export interface FilterBarSpec {
  /** which controls to render — only params the endpoint actually supports */
  controls: ReportParamKey[];
  /** option list for the `status` select (report-specific vocabulary) */
  statusOptions?: { value: string; label: string }[];
  searchPlaceholder?: string;
  /** label + bounds for a bare numeric control (days / threshold / limit) */
  numeric?: Partial<Record<"days" | "threshold" | "limit", { label: string; min?: number; max?: number; step?: string }>>;
}

interface Props extends FilterBarSpec {
  values: Partial<Record<ReportParamKey, string>>;
  onChange: (patch: Partial<Record<ReportParamKey, string | null>>) => void;
  onClear: () => void;
}

const LABEL_CLS = "text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--faint)]";

/** With htmlFor the label sits beside the control (UI pack 2: the date field and
 *  select hold their own buttons, which must not be nested in a <label>). */
function Labeled({ label, htmlFor, children }: { label: string; htmlFor?: string; children: React.ReactNode }) {
  if (htmlFor) {
    return (
      <div className="flex flex-col gap-1">
        <label htmlFor={htmlFor} className={LABEL_CLS}>
          {label}
        </label>
        {children}
      </div>
    );
  }
  return (
    <label className="flex flex-col gap-1">
      <span className={LABEL_CLS}>{label}</span>
      {children}
    </label>
  );
}

export function ReportsFilterBar({
  controls,
  statusOptions,
  searchPlaceholder,
  numeric,
  values,
  onChange,
  onClear,
}: Props) {
  const t = useT();
  const has = (k: ReportParamKey) => controls.includes(k);
  const anySet = controls.some((k) => k !== "page" && k !== "page_size" && k !== "sort_by" && k !== "sort_order" && values[k]);

  return (
    <>
      {has("search") ? (
        <div className="min-w-[180px] flex-1 sm:max-w-[280px]">
          <SearchInput
            value={values.search ?? ""}
            onCommit={(v) => onChange({ search: v || null })}
            placeholder={searchPlaceholder ?? t("common.searchPlaceholder")}
            ariaLabel={t("reports.searchReport")}
          />
        </div>
      ) : null}

      {has("status") && statusOptions ? (
        <Labeled label={t("reports.status")} htmlFor="rf-status">
          <Select
            id="rf-status"
            className={selectCls}
            value={values.status ?? ""}
            onChange={(v) => onChange({ status: v || null })}
            options={[{ value: "", label: t("reports.all") }, ...statusOptions]}
          />
        </Labeled>
      ) : null}

      {has("transaction_type") ? (
        <Labeled label={t("reports.type")} htmlFor="rf-type">
          <Select
            id="rf-type"
            className={selectCls}
            value={values.transaction_type ?? ""}
            onChange={(v) => onChange({ transaction_type: v || null })}
            options={[
              { value: "", label: t("reports.allTypes") },
              ...MOVEMENT_TYPES.map((code) => ({ value: code, label: movementTypeText(t, code) })),
            ]}
          />
        </Labeled>
      ) : null}

      {has("date_from") ? (
        <Labeled label={t("reports.from")} htmlFor="rf-from">
          <DateInput
            id="rf-from"
            className="w-[170px]"
            compact
            value={values.date_from ?? ""}
            max={values.date_to ?? undefined}
            rangeStart={values.date_from ?? undefined}
            rangeEnd={values.date_to ?? undefined}
            onChange={(v) => onChange({ date_from: v || null })}
          />
        </Labeled>
      ) : null}

      {has("date_to") ? (
        <Labeled label={t("reports.to")} htmlFor="rf-to">
          <DateInput
            id="rf-to"
            className="w-[170px]"
            compact
            value={values.date_to ?? ""}
            min={values.date_from ?? undefined}
            rangeStart={values.date_from ?? undefined}
            rangeEnd={values.date_to ?? undefined}
            onChange={(v) => onChange({ date_to: v || null })}
          />
        </Labeled>
      ) : null}

      {(["days", "threshold", "limit"] as const)
        .filter((k) => has(k))
        .map((k) => {
          const cfg = numeric?.[k] ?? { label: k };
          return (
            <Labeled key={k} label={cfg.label} htmlFor={`rf-${k}`}>
              <input
                id={`rf-${k}`}
                inputMode="numeric"
                type="number"
                min={cfg.min}
                max={cfg.max}
                step={cfg.step ?? "1"}
                className={`${fieldCls} w-24`}
                value={values[k] ?? ""}
                onChange={(e) => onChange({ [k]: e.currentTarget.value || null })}
              />
            </Labeled>
          );
        })}

      {anySet ? (
        <Button variant="ghost" size="sm" onClick={onClear} className="mb-[1px]">
          <X aria-hidden className="h-3.5 w-3.5" />
          {t("reports.clearFilters")}
        </Button>
      ) : null}
    </>
  );
}
