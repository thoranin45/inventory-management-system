"use client";

import * as React from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxItem } from "@/components/ui/combobox";
import { SearchInput } from "@/components/ui/search-input";
import { DateInput } from "@/components/ui/date-input";
import { Select } from "@/components/ui/select";
import { useProducts } from "@/lib/query/hooks";
import { useWarehouses } from "@/lib/query/warehouses";
import { MOVEMENT_GROUPS, type LedgerItem } from "@/lib/api/schemas/inventory-movements";
import type { ReportParamKey } from "@/lib/reports/use-report-params";
import { useT } from "@/lib/i18n/client";
import { MOVEMENT_GROUP_KEY } from "@/lib/ledger-copy";

/** Filter-bar size for the UI pack 2 select (the bar's other controls are 36px). */
const selectCls = "h-9 w-auto min-w-[170px] max-w-[260px] text-[12.5px]";

const FILTER_KEYS: ReportParamKey[] = [
  "product_id",
  "warehouse_id",
  "location_id",
  "batch_id",
  "movement_group",
  "reference_number",
  "from_date",
  "to_date",
  "include_transit",
  "actor",
];

export function activeFilterCount(values: Partial<Record<ReportParamKey, string>>): number {
  return FILTER_KEYS.filter((k) => values[k]).length;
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

type Patch = Partial<Record<ReportParamKey, string | null>>;

export function LedgerFilters({
  values,
  rows,
  admin,
  onChange,
  onClear,
  showDateHint,
  sortOrder,
}: {
  values: Partial<Record<ReportParamKey, string>>;
  rows: LedgerItem[];
  admin: boolean;
  onChange: (patch: Patch) => void;
  onClear: () => void;
  showDateHint: boolean;
  sortOrder: "asc" | "desc";
}) {
  const t = useT();
  const [term, setTerm] = React.useState("");
  const productQ = useProducts(term.trim().length >= 2 ? { page: 1, page_size: 20, search: term.trim() } : { page: 1, page_size: 20 });
  const productItems: ComboboxItem[] = (productQ.data?.items ?? []).map((p) => ({
    id: p.id,
    label: p.product_name,
    sublabel: p.sku ?? undefined,
  }));

  // Selected product label survives a reload: take it from the current page when possible.
  const selectedProduct: ComboboxItem | null = React.useMemo(() => {
    if (!values.product_id) return null;
    const id = Number(values.product_id);
    const fromRows = rows.find((r) => r.product.id === id)?.product;
    const fromList = productQ.data?.items.find((p) => p.id === id);
    return {
      id,
      label: fromRows?.product_name ?? fromList?.product_name ?? t("reports.productFallback", { id }),
      sublabel: fromRows?.sku ?? fromList?.sku ?? undefined,
    };
  }, [values.product_id, rows, productQ.data, t]);

  // Historical view: every warehouse incl. inactive ones, labelled — never hidden.
  const warehousesQ = useWarehouses(false);
  const warehouses = warehousesQ.data ?? [];
  const selectedWarehouse = warehouses.find((w) => String(w.id) === values.warehouse_id);

  return (
    <>
      <div className="min-w-[220px] flex-1 sm:max-w-[300px]">
        <Labeled label={t("reports.colProduct")}>
          <Combobox
            ariaLabel={t("ledger.filterProduct")}
            value={selectedProduct}
            items={productItems}
            loading={productQ.isFetching}
            onSearch={setTerm}
            placeholder={t("ledger.anyProduct")}
            onChange={(item) => onChange({ product_id: item ? String(item.id) : null, batch_id: null })}
          />
        </Labeled>
      </div>

      <Labeled label={t("ledger.warehouse")} htmlFor="lf-warehouse">
        <Select
          id="lf-warehouse"
          className={selectCls}
          value={values.warehouse_id ?? ""}
          onChange={(v) => onChange({ warehouse_id: v || null, location_id: null })}
          options={[
            { value: "", label: t("ledger.allWarehouses") },
            ...warehouses.map((w) => ({
              value: String(w.id),
              code: w.warehouse_code,
              label: `${w.warehouse_name}${w.is_active ? "" : ` (${t("ledger.inactive")})`}`,
            })),
          ]}
        />
      </Labeled>

      <Labeled label={t("ledger.location")} htmlFor="lf-location">
        <Select
          id="lf-location"
          className={selectCls}
          value={values.location_id ?? ""}
          disabled={!selectedWarehouse}
          onChange={(v) => onChange({ location_id: v || null })}
          options={[
            { value: "", label: t("ledger.allLocations") },
            ...(selectedWarehouse?.locations ?? []).map((l) => ({
              value: String(l.id),
              code: l.location_code,
              label: `${l.location_name ?? ""}${l.is_active ? "" : ` (${t("ledger.inactive")})`}`.trim() || l.location_code,
            })),
          ]}
        />
      </Labeled>

      <Labeled label={t("reports.type")} htmlFor="lf-group">
        <Select
          id="lf-group"
          className={selectCls}
          value={values.movement_group ?? ""}
          onChange={(v) => onChange({ movement_group: v || null })}
          options={[
            { value: "", label: t("ledger.allMovements") },
            ...MOVEMENT_GROUPS.map((g) => ({
              value: g.key,
              label: MOVEMENT_GROUP_KEY[g.key] ? t(MOVEMENT_GROUP_KEY[g.key]) : g.label,
            })),
          ]}
        />
      </Labeled>

      <div className="min-w-[160px] sm:max-w-[200px]">
        <Labeled label={t("ledger.referenceNo")}>
          <SearchInput
            value={values.reference_number ?? ""}
            onCommit={(val) => onChange({ reference_number: val.trim() || null })}
            placeholder={t("ledger.referencePh")}
            ariaLabel={t("ledger.referenceAria")}
          />
        </Labeled>
      </div>

      <Labeled label={t("reports.from")} htmlFor="lf-from">
        <DateInput
          id="lf-from"
          className="w-[170px]"
          compact
          value={values.from_date ?? ""}
          max={values.to_date ?? undefined}
          rangeStart={values.from_date ?? undefined}
          rangeEnd={values.to_date ?? undefined}
          onChange={(v) => onChange({ from_date: v || null })}
        />
      </Labeled>
      <Labeled label={t("reports.to")} htmlFor="lf-to">
        <DateInput
          id="lf-to"
          className="w-[170px]"
          compact
          value={values.to_date ?? ""}
          min={values.from_date ?? undefined}
          rangeStart={values.from_date ?? undefined}
          rangeEnd={values.to_date ?? undefined}
          onChange={(v) => onChange({ to_date: v || null })}
        />
      </Labeled>

      <Labeled label={t("ledger.order")} htmlFor="lf-order">
        <Select
          id="lf-order"
          className={selectCls}
          value={sortOrder}
          onChange={(v) => onChange({ sort_order: v === "asc" ? "asc" : null })}
          options={[
            { value: "desc", label: t("ledger.newestFirst") },
            { value: "asc", label: t("ledger.oldestFirst") },
          ]}
        />
      </Labeled>

      {admin ? (
        <div className="min-w-[140px] sm:max-w-[180px]">
          <Labeled label={t("ledger.performedBy")}>
            {/* min-w-0: the search box's default 200px minimum overflowed this 180px column
                and covered the "show in-transit" checkbox next to it (UI-QA-1 target-size). */}
            <SearchInput
              className="min-w-0"
              value={values.actor ?? ""}
              onCommit={(val) => onChange({ actor: val.trim() || null })}
              placeholder={t("ledger.exactUsername")}
              ariaLabel={t("ledger.filterOperator")}
            />
          </Labeled>
        </div>
      ) : null}

      <label className="flex h-9 items-center gap-2 text-[12.5px]">
        <input
          type="checkbox"
          checked={values.include_transit === "true"}
          onChange={(e) => onChange({ include_transit: e.currentTarget.checked ? "true" : null })}
        />
        {t("ledger.showTransit")}
      </label>

      {values.batch_id ? (
        <span className="inline-flex h-9 items-center gap-1 rounded-[var(--r-full)] border border-[var(--border)] px-3 text-[12px]">
          {t("ledger.lotNo", { id: values.batch_id })}
          <button type="button" aria-label={t("ledger.removeLot")} onClick={() => onChange({ batch_id: null })}>
            <X aria-hidden className="h-3.5 w-3.5" />
          </button>
        </span>
      ) : null}

      {activeFilterCount(values) ? (
        <Button variant="ghost" onClick={onClear}>
          <X aria-hidden className="h-4 w-4" />
          {t("reports.clearFilters")}
        </Button>
      ) : null}

      {showDateHint ? (
        <p role="status" className="basis-full text-[12px] text-[var(--warning)]">
          {t("ledger.dateHint")}
        </p>
      ) : null}
    </>
  );
}
