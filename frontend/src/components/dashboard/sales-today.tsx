"use client";

import Link from "next/link";

import { Panel, PanelHead } from "@/components/ui/panel";
import type { DashboardSummary } from "@/lib/api/schemas/dashboard";
import { formatCount } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";

/**
 * UI pack 3c (board 17): the day's sales work in one card. The outbound flow
 * (awaiting pick › packing › ready › shipped today) on top, then the rows of
 * the old "today" summary and queues that are not counted elsewhere on the
 * page: waiting to start picking, being picked, received from POs today and
 * orders blocked by expired lots.
 */
export function SalesToday({ data }: { data: DashboardSummary }) {
  const t = useT();
  const s = data.sales;
  const active = s.CONFIRMED + s.PICKING + s.PACKING + s.READY_TO_SHIP;
  const steps = [
    { key: "pick", label: t("dashboard.flowPick"), n: s.CONFIRMED + s.PICKING, href: "/picking" },
    { key: "pack", label: t("dashboard.flowPack"), n: s.PACKING, href: "/packing" },
    { key: "ready", label: t("dashboard.flowReady"), n: s.READY_TO_SHIP, href: "/shipping" },
    { key: "shipped", label: t("dashboard.flowShipped"), n: s.shipped_today, href: "/sales" },
  ];
  const blocked = s.attention_required;
  const rows: { key: string; label: string; value: string; tone?: "danger" | "success" }[] = [
    { key: "confirmed", label: t("dashboard.salesWaitPick"), value: formatCount(s.CONFIRMED) },
    { key: "picking", label: t("dashboard.inPicking"), value: formatCount(s.PICKING) },
    { key: "po", label: t("dashboard.poReceivedToday"), value: formatCount(data.purchase_orders.received_today) },
    {
      key: "blocked",
      label: t("dashboard.blockedSales"),
      value: blocked > 0 ? formatCount(blocked) : t("dashboard.salesBlockedNone", { n: formatCount(0) }),
      tone: blocked > 0 ? "danger" : "success",
    },
  ];

  return (
    <Panel className="wc-sales-today">
      <PanelHead title={t("dashboard.salesTitle")} aside={t("dashboard.salesActive", { n: formatCount(active) })} />
      <div className="flex flex-col gap-3 p-[18px] max-[767.98px]:p-[14px]">
        <ol className="wc-flow" aria-label={t("dashboard.flowTitle")}>
          {steps.map((step) => (
            <li key={step.key} className="min-w-0" data-step={step.key}>
              <Link
                href={step.href}
                className={cn(
                  "flex h-full flex-col gap-1 rounded-[var(--r-md)] border border-[var(--border)] px-3 py-[10px] transition-colors hover:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]",
                  step.key === "shipped" ? "bg-[var(--success-subtle)]" : "bg-[var(--surface)]",
                )}
              >
                <span className="text-[12px] leading-tight text-[var(--muted)] [text-wrap:balance]">{step.label}</span>{" "}
                <span className={cn("qty text-[22px] font-semibold leading-none", step.n === 0 && "text-[var(--faint)]")}>
                  {formatCount(step.n)}
                </span>
              </Link>
            </li>
          ))}
        </ol>
        <dl className="flex flex-col">
          {rows.map((row) => (
            <div
              key={row.key}
              data-row={row.key}
              className="flex items-center justify-between gap-3 border-b border-[var(--border)] py-2 text-[12.5px] last:border-b-0"
            >
              <dt className="text-[var(--muted)]">{row.label}</dt>
              <dd
                className={cn(
                  "qty font-semibold",
                  row.tone === "danger" && "text-[var(--danger)]",
                  row.tone === "success" && "text-[var(--success)]",
                )}
              >
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </Panel>
  );
}
