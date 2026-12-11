import type { DashboardSummary, AttentionSummary } from "@/lib/api/schemas/dashboard";
import type { ArAging } from "@/lib/api/schemas/payments";
import type { ApAging } from "@/lib/api/schemas/payables";
import { compareDecimals, subtractDecimals } from "@/lib/decimal";
import { formatMoney } from "@/lib/format";
import type { MessageKey, MessageVars } from "@/lib/i18n/translate";

/**
 * UI pack 3 (board 12): the live figure on each report card. Every figure is
 * a COUNT of records (products, orders) or a money total, never a sum of
 * quantities across products: those have different units.
 */
export type FigureTone = "danger" | "warning" | "accent" | "muted";

export interface ReportFigure {
  value: string;
  unit: string;
  tone: FigureTone;
  /** a short call to action beside the figure */
  chip?: string;
}

type T = (key: MessageKey, vars?: MessageVars) => string;

const n = (v: number) => v.toLocaleString("en-US");

/** count → figure: `whenSome` tone/chip above 0, a calm muted 0 otherwise */
function countFigure(count: number, unit: string, whenSome: { tone: FigureTone; chip?: string }, zeroChip?: string): ReportFigure {
  return count > 0
    ? { value: n(count), unit, tone: whenSome.tone, chip: whenSome.chip }
    : { value: "0", unit, tone: "muted", chip: zeroChip };
}

/** The inventory and order report cards. null = no honest single figure (pick a range, or mixed units). */
export function reportFigure(
  slug: string,
  t: T,
  summary: DashboardSummary | undefined,
  attention: AttentionSummary | undefined,
): ReportFigure | null {
  if (slug === "movements") return { value: t("reports.pickRange"), unit: "", tone: "muted" };
  if (!attention || !summary) return null;
  const inTransit = summary.transfers.IN_TRANSIT + summary.transfers.PARTIALLY_RECEIVED;
  switch (slug) {
    case "expired":
      return countFigure(attention.expired_inventory_products, t("reports.unitProducts"), { tone: "danger", chip: t("reports.chipActNow") });
    case "near-expiry":
      return countFigure(attention.near_expiry_products, t("reports.unitProducts"), { tone: "warning", chip: t("reports.chipReview") });
    case "low-stock":
      return countFigure(attention.low_operational_stock, t("reports.unitProducts"), { tone: "warning", chip: t("reports.chipReorder") });
    case "in-transit":
    case "transfers":
      return countFigure(inTransit, t("reports.unitInTransit"), { tone: "accent" }, t("reports.noneInTransit"));
    case "sales": {
      const s = summary.sales;
      const open = s.CONFIRMED + s.PICKING + s.PACKING + s.READY_TO_SHIP;
      const chip = s.shipped_today > 0 ? t("reports.chipShippedToday", { n: s.shipped_today }) : undefined;
      return { ...countFigure(open, t("reports.unitOpenOrders"), { tone: "accent" }), chip };
    }
    case "purchase-orders":
      return countFigure(summary.purchase_orders.pending_receiving, t("reports.unitAwaitingReceipt"), {
        tone: "warning",
        chip: t("reports.chipChase"),
      });
    default:
      return null; // operational-stock: quantities of different units do not add up
  }
}

/** Money owed (AR) or to pay (AP): the total, and how much of it is past due. */
export function agingFigure(totals: ArAging["totals"] | ApAging["totals"] | undefined, unit: string, t: T): ReportFigure | null {
  if (!totals) return null;
  const overdue = subtractDecimals(totals.total, totals.not_due, 2);
  const late = compareDecimals(overdue, "0") > 0;
  return {
    value: formatMoney(totals.total),
    unit,
    tone: late ? "warning" : compareDecimals(totals.total, "0") > 0 ? "accent" : "muted",
    chip: late ? t("reports.chipOverdue", { amount: formatMoney(overdue) }) : t("reports.chipNoneOverdue"),
  };
}
