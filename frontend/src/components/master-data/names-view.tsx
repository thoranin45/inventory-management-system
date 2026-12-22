"use client";

import * as React from "react";

import { NAME_SORT_FIELDS, brandInput, unitInput, type NameInput, type NameRow } from "@/lib/api/schemas/master-data";
import { useT, type I18nValue } from "@/lib/i18n/client";
import { brandHooks, unitHooks } from "@/lib/query/master-data";
import { formatCount } from "@/lib/format";
import { MasterDataScreen, type MasterDataConfig } from "./master-data-screen";

/** Units and brands: one name each, with how many products use it. */
const makeCfg = (t: I18nValue["t"], kind: "unit" | "brand"): MasterDataConfig<NameRow, NameInput> => {
  const hooks = kind === "unit" ? unitHooks : brandHooks;
  const noun = t(`masterData.${kind}Noun`);
  return {
    resource: kind,
    noun,
    items: t(`masterData.${kind}sTitle`).toLowerCase(),
    title: t(`masterData.${kind}sTitle`),
    subtitle: (total) => (total ? t(`masterData.${kind}Count`, { n: formatCount(total) }) : t(`masterData.${kind}sSubtitle`)),
    searchPlaceholder: t(`masterData.${kind}Search`),
    sortFields: NAME_SORT_FIELDS,
    schema: kind === "unit" ? unitInput : brandInput,
    fields: [
      {
        name: "name",
        label: t(`masterData.${kind}Name`),
        required: true,
        placeholder: t(`masterData.${kind}Placeholder`),
        autoComplete: "off",
      },
    ],
    emptyForm: { name: "" },
    toForm: (r) => ({ name: r.name }),
    rowId: (r) => r.id,
    rowName: (r) => r.name,
    deleteBody: () => t(`masterData.${kind}DeleteBody`),
    columns: [
      { key: "name", header: t(`masterData.${kind}Name`), sortField: "name", cell: (r) => <span className="font-medium">{r.name}</span> },
      { key: "products", header: t("masterData.colProducts"), align: "right", cell: (r) => <span className="tabular-nums">{formatCount(r.product_count)}</span> },
    ],
    card: (r) => ({ title: r.name, meta: t("masterData.productsUsing", { n: formatCount(r.product_count) }) }),
    useList: hooks.useList,
    useCreate: hooks.useCreate,
    useUpdate: hooks.useUpdate,
    useDelete: hooks.useDelete,
  };
};

export function NamesView({ kind }: { kind: "unit" | "brand" }) {
  const t = useT();
  const cfg = React.useMemo(() => makeCfg(t, kind), [t, kind]);
  return <MasterDataScreen cfg={cfg} />;
}
