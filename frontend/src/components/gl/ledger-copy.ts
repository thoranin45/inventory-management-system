import {
  JOURNAL_SOURCES,
  POSTING_ROLES,
  type GlPosting,
  type JournalEntryRow,
  type JournalSource,
  type PostingRole,
} from "@/lib/api/schemas/gl";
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

/** The page that shows the document, or null when it has none of its own. */
export function sourceHref(sourceType: string, sourceId: number | null, documentNumber: string | null): string | null {
  if (sourceId === null) return null;
  const search = documentNumber ? `?search=${encodeURIComponent(documentNumber)}` : "";
  switch (sourceType.replace(VOID, "")) {
    case "INVOICE":
      return `/invoices/${sourceId}`;
    case "ADJUSTMENT_NOTE":
      return `/adjustment-notes/${sourceId}`;
    case "COUNTER_REFUND": // it is named after its adjustment note
      return `/adjustment-notes${search}`;
    case "PAYMENT_RECEIPT":
      return `/payment-receipts/${sourceId}`;
    case "SUPPLIER_BILL":
      return `/supplier-bills?open=${sourceId}`;
    case "PAYMENT_VOUCHER":
      return `/payment-vouchers?open=${sourceId}`;
    case "PAY_RUN":
      return `/payroll/${sourceId}`;
    case "SHIPMENT":
    case "SALES_RETURN":
    case "SALES_ORDER":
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
