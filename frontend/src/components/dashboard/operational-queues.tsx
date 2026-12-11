"use client";

import Link from "next/link";
import {
  ChevronRight,
  Truck,
  ArrowLeftRight,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import { Panel, PanelHead } from "@/components/ui/panel";
import { PanelScroll } from "@/components/ui/panel-scroll";
import { formatCount } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import type { DashboardSummary } from "@/lib/api/schemas/dashboard";

function QueueRow({
  icon: Icon,
  name,
  desc,
  count,
  href,
}: {
  icon: LucideIcon;
  name: string;
  desc: string;
  count: number;
  href: string;
}) {
  return (
    <Link
      href={href}
      className="group flex items-center gap-[14px] border-t border-[var(--border)] px-[18px] py-[14px] first:border-t-0 hover:bg-[var(--surface-sunken)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)] max-[767.98px]:px-[14px]"
    >
      <span className="grid h-[34px] w-[34px] flex-none place-items-center rounded-[var(--r-md)] bg-[var(--surface-sunken)] text-[var(--muted)] group-hover:text-[var(--foreground)]">
        <Icon aria-hidden className="h-4 w-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-[1px]">
        <span className="text-[13.5px] font-semibold">{name}</span>
        <span className="truncate text-[11.5px] text-[var(--muted)]">{desc}</span>
      </span>
      <span className="qty min-w-[2ch] flex-none text-right text-[19px] font-semibold">
        {formatCount(count)}
      </span>
      <ChevronRight
        aria-hidden
        className="h-[15px] w-[15px] flex-none text-[var(--faint)] transition-transform duration-[var(--dur-1)] group-hover:translate-x-[3px] group-hover:text-[var(--muted)]"
      />
    </Link>
  );
}

/**
 * UI pack 3 (board 6): outbound work as one flow, left to right, instead of
 * three separate rows: awaiting pick (confirmed + being picked) › packing ›
 * ready to ship › shipped today. Each step opens the page that works on it.
 */
function OutboundFlow({ data }: { data: DashboardSummary }) {
  const t = useT();
  const s = data.sales;
  const steps = [
    { key: "pick", label: t("dashboard.flowPick"), n: s.CONFIRMED + s.PICKING, href: "/picking" },
    { key: "pack", label: t("dashboard.flowPack"), n: s.PACKING, href: "/packing" },
    { key: "ready", label: t("dashboard.flowReady"), n: s.READY_TO_SHIP, href: "/shipping" },
    { key: "shipped", label: t("dashboard.flowShipped"), n: s.shipped_today, href: "/sales" },
  ];
  return (
    <div className="px-[18px] pb-[14px] pt-[4px] max-[767.98px]:px-[14px]">
      <h3 className="mb-2 text-[11.5px] font-semibold text-[var(--muted)]">{t("dashboard.flowTitle")}</h3>
      <ol className="grid grid-cols-4 gap-2 max-[520px]:grid-cols-2" aria-label={t("dashboard.flowTitle")}>
        {steps.map((step, i) => (
          <li key={step.key} className="relative min-w-0" data-step={step.key}>
            <Link
              href={step.href}
              className={cn(
                "flex h-full flex-col gap-1 rounded-[var(--r-md)] border border-[var(--border)] px-3 py-[10px] transition-colors hover:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]",
                step.key === "shipped" ? "bg-[var(--success-subtle)]" : "bg-[var(--surface)]",
              )}
            >
              <span className="truncate text-[12px] text-[var(--muted)]">{step.label}</span>{" "}
              <span className={cn("qty text-[22px] font-semibold leading-none", step.n === 0 && "text-[var(--faint)]")}>
                {formatCount(step.n)}
              </span>
            </Link>
            {i < steps.length - 1 ? (
              <ChevronRight
                aria-hidden
                className="pointer-events-none absolute -right-[11px] top-1/2 z-[1] h-[14px] w-[14px] -translate-y-1/2 text-[var(--faint)] max-[520px]:hidden"
              />
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function OperationalQueues({ data }: { data: DashboardSummary }) {
  const t = useT();
  const s = data.sales;
  const openTransfers = data.transfers.IN_TRANSIT + data.transfers.PARTIALLY_RECEIVED;
  const active =
    s.CONFIRMED + s.PICKING + s.PACKING + s.READY_TO_SHIP + data.purchase_orders.pending_receiving + openTransfers;

  return (
    <Panel className="wc-queues">
      <PanelHead title={t("dashboard.queuesTitle")} aside={t("dashboard.activeAside", { n: active })} />
      <PanelScroll label={t("dashboard.queuesTitle")} className="flex flex-col">
        <OutboundFlow data={data} />
        <QueueRow
          icon={Truck}
          name={t("dashboard.poReceiving")}
          desc={t("dashboard.poReceivingDesc")}
          count={data.purchase_orders.pending_receiving}
          href="/purchase-orders"
        />
        <QueueRow
          icon={ArrowLeftRight}
          name={t("dashboard.transfers")}
          desc={t("dashboard.transfersDesc")}
          count={openTransfers}
          href="/transfers"
        />
      </PanelScroll>
    </Panel>
  );
}
