import {
  JOURNAL_SOURCES,
  POSTING_ROLES,
  type GlPosting,
  type JournalEntryRow,
  type JournalSource,
  type PostingRole,
} from "@/lib/api/schemas/gl";
import type { DocKind } from "@/lib/api/schemas/document-trail";
import { documentHref } from "@/lib/doc-trail";
import { formatDocDate } from "@/lib/format";
import type { Locale } from "@/lib/i18n/config";
import type { T } from "./parts";

const VOID = /_VOID$/;

/** "Invoice", or "Invoice (void)" for the entry that takes back a document from before the start date. */
export function sourceLabel(t: T, sourceType: string): string {
  const type = sourceType.replace(VOID, "");
  if (!(JOURNAL_SOURCES as readonly string[]).includes(type)) return sourceType;
  const doc = t(`posting.src_${type as JournalSource}`);
  return VOID.test(sourceType) ? t("posting.voidOf", { doc }) : doc;
}

/** Sources that have a page of their own. */
const PAGE_OF: Record<string, DocKind> = {
  INVOICE: "INVOICE",
  ADJUSTMENT_NOTE: "ADJUSTMENT_NOTE",
  PAYMENT_RECEIPT: "PAYMENT_RECEIPT",
  SUPPLIER_BILL: "SUPPLIER_BILL",
  PAYMENT_VOUCHER: "PAYMENT_VOUCHER",
  SALES_ORDER: "SALES_ORDER",
  SHIPMENT: "SALES_ORDER", // its id is the order's
  STOCK_ADJUSTMENT: "STOCK_ADJUSTMENT",
  JOURNAL_ENTRY: "JOURNAL_ENTRY",
};
export function sourceStop(sourceType: string, sourceId: number | null): { kind: DocKind; id: number } | null {
  const kind = PAGE_OF[sourceType.replace(VOID, "")];
  return kind && sourceId !== null ? { kind, id: sourceId } : null;
}

/** The page that shows the document, or the list with it alone; null when neither has it. */
export function sourceHref(sourceType: string, sourceId: number | null, documentNumber: string | null): string | null {
  if (sourceId === null) return null;
  const page = sourceStop(sourceType, sourceId);
  if (page) return documentHref(page.kind, page.id);
  const search = documentNumber ? `?search=${encodeURIComponent(documentNumber)}` : "";
  switch (sourceType.replace(VOID, "")) {
    case "COUNTER_REFUND": // it is named after its adjustment note
      return `/adjustment-notes${search}`;
    case "PAY_RUN":
      return `/payroll/${sourceId}`;
    case "SALES_RETURN":
      return `/sales${search}`;
    case "GOODS_RECEIPT":
      return `/purchase-orders${search}`;
    default:
      return null;
  }
}

/** Why a document could not be posted. `problem_detail` is a role, an account code, a date or a message. */
export function problemText(t: T, posting: GlPosting, locale: Locale): string {
  const { problem, problem_detail: raw } = posting;
  if (!problem) return "";
  let detail = raw ?? "—";
  if (problem === "RULE_MISSING" && (POSTING_ROLES as readonly string[]).includes(detail)) {
    detail = t(`posting.role_${detail as PostingRole}`);
  }
  if (problem === "NO_FISCAL_YEAR" || problem === "PERIOD_CLOSED") detail = formatDocDate(detail, locale);
  return t(`posting.prob${problem}`, { detail });
}

/** The reasons gl_manual_service.py writes itself. */
const OWN_REASON: Record<string, "opening.reasonChanged" | "opening.reasonRemoved"> = {
  "Opening balances changed": "opening.reasonChanged",
  "Opening balances removed": "opening.reasonRemoved",
};

/** The entry's description; the server writes a reversal's in English ("Reversal of JV-…: reason"). */
export function entryText(
  t: T,
  entry: Pick<JournalEntryRow, "source_type" | "description" | "reverses_entry_number">,
): string {
  if (!entry.reverses_entry_number) {
    return entry.source_type === "OPENING_BALANCE" ? t("posting.src_OPENING_BALANCE") : entry.description;
  }
  const raw = /^Reversal of \S+: ([\s\S]*)$/.exec(entry.description)?.[1];
  const reason = raw && raw in OWN_REASON ? t(OWN_REASON[raw]) : raw;
  return reason && reason !== "no reason given"
    ? t("posting.reversalOfBecause", { n: entry.reverses_entry_number, reason })
    : t("posting.reversalOf", { n: entry.reverses_entry_number });
}
