"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeftRight, ClipboardCheck, Clock, Layers, PackageOpen, ShieldCheck, TrendingDown, type LucideIcon } from "lucide-react";

import { Skeleton } from "@/components/ui/states";
import { useSession } from "@/components/session-provider";
import { isAdmin } from "@/lib/auth/permissions";
import { NEAR_EXPIRY_WINDOW_DAYS, kpiGroupsFor, nearExpiryLots, type KpiKey } from "@/lib/dashboard-metrics";
import { formatCount } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { useAttentionSummary, useDashboardSummary, useProducts } from "@/lib/query/hooks";
import { useExpiredStockReport } from "@/lib/query/reports";
import {
  figureOf,
  useExpiryBucketsQuery,
  usePendingAdjustmentCount,
  usePickQueueCount,
  type Figure,
} from "./dashboard-data";

/* One small component per tile, so only the tiles a role sees fetch anything. */

function LowTile() {
  return <KpiTile k="low" figure={figureOf(useAttentionSummary(), (d) => d.low_operational_stock)} />;
}

function NearTile() {
  const { buckets, isError } = useExpiryBucketsQuery();
  return <KpiTile k="near" figure={buckets ? nearExpiryLots(buckets) : isError ? null : undefined} />;
}

function ExpiredTile() {
  return <KpiTile k="expired" figure={figureOf(useExpiredStockReport({}), (d) => d.items.length)} />;
}

function ApprovalsTile() {
  return <KpiTile k="approvals" figure={usePendingAdjustmentCount()} />;
}

function MineTile() {
  return <KpiTile k="mine" figure={usePendingAdjustmentCount()} />;
}

function PickTile() {
  return <KpiTile k="pick" figure={usePickQueueCount()} />;
}

function ReceiptsTile() {
  return <KpiTile k="receipts" figure={figureOf(useDashboardSummary(), (d) => d.purchase_orders.pending_receiving)} />;
}

function TransfersTile() {
  return (
    <KpiTile
      k="transfers"
      figure={figureOf(useDashboardSummary(), (d) => d.transfers.IN_TRANSIT + d.transfers.PARTIALLY_RECEIVED)}
    />
  );
}

function SkusTile() {
  return <KpiTile k="skus" figure={figureOf(useProducts({ page: 1, page_size: 1 }), (d) => d.pagination.total_items)} />;
}

const TILE: Record<KpiKey, () => React.ReactElement> = {
  low: LowTile,
  near: NearTile,
  expired: ExpiredTile,
  approvals: ApprovalsTile,
  pick: PickTile,
  skus: SkusTile,
  receipts: ReceiptsTile,
  mine: MineTile,
  transfers: TransfersTile,
};

const LABEL: Record<KpiKey, MessageKey> = {
  low: "dashboard.kpiLow",
  near: "dashboard.kpiNear",
  expired: "dashboard.kpiExpired",
  approvals: "dashboard.kpiApprovals",
  pick: "dashboard.kpiPick",
  skus: "dashboard.kpiSkus",
  receipts: "dashboard.kpiReceipts",
  mine: "dashboard.kpiMine",
  transfers: "dashboard.kpiTransfers",
};

/** Each tile opens the page that lists exactly what it counts. */
export const KPI_HREF: Record<KpiKey, string> = {
  low: "/reports/low-stock",
  near: `/reports/near-expiry?days=${NEAR_EXPIRY_WINDOW_DAYS}`,
  expired: "/reports/expired",
  approvals: "/stock-adjustments?status=PENDING",
  pick: "/picking",
  skus: "/products",
  receipts: "/purchase-orders",
  mine: "/stock-adjustments?status=PENDING",
  transfers: "/transfers",
};

/**
 * UI pack 3 (board 6): each tile has an icon, a colour that says how urgent a
 * non-zero count is, and a hint naming the next step. A zero is calm (neutral)
 * and says so, so colour never flags work that is not there.
 */
type KpiTone = "danger" | "warning" | "accent" | "success" | "neutral";
const KPI_META: Record<KpiKey, { icon: LucideIcon; tone: KpiTone; hint: MessageKey }> = {
  low: { icon: TrendingDown, tone: "warning", hint: "dashboard.hintLow" },
  near: { icon: Clock, tone: "warning", hint: "dashboard.hintNear" },
  expired: { icon: AlertTriangle, tone: "danger", hint: "dashboard.hintExpired" },
  approvals: { icon: ShieldCheck, tone: "warning", hint: "dashboard.hintApprovals" },
  pick: { icon: ClipboardCheck, tone: "accent", hint: "dashboard.hintPick" },
  skus: { icon: Layers, tone: "success", hint: "dashboard.hintSkus" },
  receipts: { icon: PackageOpen, tone: "accent", hint: "dashboard.hintReceipts" },
  mine: { icon: ShieldCheck, tone: "warning", hint: "dashboard.hintMine" },
  transfers: { icon: ArrowLeftRight, tone: "accent", hint: "dashboard.hintTransfers" },
};

export function kpiTone(k: KpiKey, figure: Figure): KpiTone {
  if (typeof figure !== "number" || figure <= 0) return "neutral";
  return KPI_META[k].tone;
}

function KpiTile({ k, figure }: { k: KpiKey; figure: Figure }) {
  const t = useT();
  const meta = KPI_META[k];
  const Icon = meta.icon;
  const tone = kpiTone(k, figure);
  // a zero needs nothing, except the catalogue tile, which always offers its list
  const hint = figure === 0 && k !== "skus" ? t("dashboard.hintClear") : t(meta.hint);
  return (
    <Link href={KPI_HREF[k]} className="wc-kpi" data-kpi={k} data-tone={tone}>
      <span className="wc-kpi-top">
        <span className="wc-kpi-label">{t(LABEL[k])}</span>
        <span aria-hidden className="wc-kpi-icon">
          <Icon className="h-[15px] w-[15px]" />
        </span>
      </span>{" "}
      {/* the spaces keep label, figure and hint apart in the link's spoken name; flex layout does not render them */}
      {figure === undefined ? (
        <Skeleton className="wc-kpi-skeleton" />
      ) : figure === null ? (
        <span className="wc-kpi-value text-[var(--faint)]" title={t("dashboard.kpiUnavailable")}>
          —<span className="sr-only">{t("dashboard.kpiUnavailable")}</span>
        </span>
      ) : (
        <span className="wc-kpi-value qty">{formatCount(figure)}</span>
      )}{" "}
      <span className="wc-kpi-hint">
        {hint}
        <span aria-hidden> →</span>
      </span>
    </Link>
  );
}

function KpiGroup({ title, keys }: { title: string; keys: readonly KpiKey[] }) {
  return (
    <div className="wc-kpi-group">
      <h2 className="wc-kpi-group-title">{title}</h2>
      <div className="wc-kpi-strip">
        {keys.map((k) => {
          const Tile = TILE[k];
          return <Tile key={k} />;
        })}
      </div>
    </div>
  );
}

/**
 * UI pack 3c (board 17): eight whole-number counts in two groups, "work
 * waiting" and "stock health". Each count appears once on the page.
 */
export function KpiZone() {
  const t = useT();
  const { user } = useSession();
  const groups = kpiGroupsFor(isAdmin(user.role));
  return (
    <section className="wc-kpi-groups" aria-label={t("dashboard.kpiAria")}>
      <KpiGroup title={t("dashboard.groupWork")} keys={groups.work} />
      <KpiGroup title={t("dashboard.groupHealth")} keys={groups.health} />
    </section>
  );
}
