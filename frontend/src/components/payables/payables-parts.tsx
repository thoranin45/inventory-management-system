"use client";

import * as React from "react";

import { Combobox, type ComboboxItem } from "@/components/ui/combobox";
import { Field } from "@/components/invoices/doc-parts";
import { useT } from "@/lib/i18n/client";
import { useBills } from "@/lib/query/payables";
import { useSupplierSearch } from "@/lib/query/purchase-orders";

/** Shared pieces for the F4b supplier-bill and payment-voucher screens. */

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = React.useState(value);
  React.useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

export function SupplierPicker({ id, value, onPick, error }: {
  id: string;
  value: ComboboxItem | null;
  onPick: (item: ComboboxItem | null) => void;
  error?: string;
}) {
  const t = useT();
  const [term, setTerm] = React.useState("");
  const debounced = useDebounced(term, 250);
  const { data, isFetching } = useSupplierSearch(debounced);
  const items: ComboboxItem[] = (data ?? []).map((s) => ({
    id: s.id,
    label: s.supplier_name,
    sublabel: [s.contact_name, s.phone].filter(Boolean).join(" · ") || undefined,
  }));
  return (
    <Field label={t("payables.supplier")} error={error} htmlFor={id}>
      <Combobox
        id={id}
        ariaLabel={t("payables.searchSuppliers")}
        value={value}
        onChange={onPick}
        onSearch={setTerm}
        items={items}
        loading={isFetching}
        placeholder={t("payables.searchSuppliersPlaceholder")}
        emptyText={t("payables.noSuppliers")}
      />
    </Field>
  );
}

/** Issued bills of one supplier that still have a balance, oldest due first (max 100). */
export function useOpenBills(supplierId: number | null) {
  const query = useBills(
    {
      page: 1,
      page_size: 100,
      supplier_id: supplierId ?? undefined,
      payment: "open",
      sort_by: "due_date",
      sort_order: "asc",
    },
    supplierId !== null,
  );
  // while those of another supplier are fetched, the list still holds the ones before: never to be paid here
  return { ...query, data: query.isPlaceholderData ? undefined : query.data };
}

export function billRef(t: ReturnType<typeof useT>, bill: { id: number; bill_number?: string | null }): string {
  return bill.bill_number ?? t("payables.draftRef", { id: bill.id });
}
