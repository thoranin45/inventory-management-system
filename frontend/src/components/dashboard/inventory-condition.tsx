"use client";

import Link from "next/link";

import { Panel, PanelHead } from "@/components/ui/panel";
import type { DashboardSummary } from "@/lib/api/schemas/dashboard";
import { NEAR_EXPIRY_WINDOW_DAYS } from "@/lib/dashboard-metrics";
import { formatCount } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";

/**
 * UI pack 3c (board 17) — stock condition counted in PRODUCTS, not in
 * quantities: products are kept in different units (kg, bags, sacks), so a
 * sum of their quantities means nothing. Each row says how many of the
 * products with stock are in that state; a product can be in several rows
 * (part reserved, part available), so the rows are not slices of a whole.
 * The quantities, with their units, are one link away.
 */
export function InventoryCondition({ data }: { data: DashboardSummary }) {
  const t = useT();
  const counts = data.inventory_products;
  const withStock = counts?.with_stock ?? 0;
  const rows: { key: string; label: string; n: number | undefined; color: string; tone?: "danger" | "warning" }[] = [
    { key: "available", label: t("dashboard.condAvailable"), n: counts?.available, color: "var(--success)" },
    { key: "reserved", label: t("dashboard.condReserved"), n: counts?.reserved, color: "var(--faint)" },
    { key: "in_transit", label: t("dashboard.condTransit"), n: counts?.in_transit, color: "var(--accent)" },
    { key: "expired", label: t("dashboard.condExpired"), n: counts?.expired, color: "var(--danger)", tone: "danger" },
    {
      key: "near_expiry",
      label: t("dashboard.condNear", { n: formatCount(NEAR_EXPIRY_WINDOW_DAYS) }),
      n: counts?.near_expiry,
      color: "var(--warning)",
      tone: "warning",
    },
  ];

  return (
    <Panel className="wc-condition">
      <PanelHead
        title={t("dashboard.conditionTitle")}
        aside={counts ? t("dashboard.condWithStock", { n: formatCount(withStock) }) : undefined}
      />
      <div className="flex flex-col gap-[10px] p-[18px] max-[767.98px]:p-[14px]">
        {counts && withStock === 0 ? (
          <p className="py-2 text-[12px] text-[var(--muted)]">{t("dashboard.noStock")}</p>
        ) : (
          <ul aria-label={t("dashboard.conditionTitle")} className="flex flex-col gap-[10px]">
            {rows.map((row) => {
              const n = row.n ?? 0;
              const width = withStock > 0 ? Math.min(100, (n / withStock) * 100) : 0;
              return (
                <li key={row.key} data-cond={row.key} className="flex flex-col gap-[5px]">
                  <span className="flex items-baseline justify-between gap-3 text-[12.5px]">
                    <span className="min-w-0 truncate text-[var(--text)]">{row.label}</span>
                    <span
                      className={cn(
                        "qty flex-none font-semibold",
                        n > 0 && row.tone === "danger" && "text-[var(--danger)]",
                        n > 0 && row.tone === "warning" && "text-[var(--warning)]",
                      )}
                    >
                      {row.n === undefined ? "—" : t("dashboard.condItems", { n: formatCount(n) })}
                    </span>
                  </span>
                  <span className="wc-cond-track" aria-hidden>
                    <i style={{ width: `${width.toFixed(1)}%`, background: row.color }} />
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        <Link
          href="/reports/operational-stock"
          className="mt-1 self-start text-[12px] font-medium text-[var(--accent)] hover:underline"
        >
          {t("dashboard.condPerProduct")} <span aria-hidden>→</span>
        </Link>
      </div>
    </Panel>
  );
}
