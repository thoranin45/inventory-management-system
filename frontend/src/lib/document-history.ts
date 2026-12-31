import type { HistoryEvent } from "@/lib/api/schemas/document-trail";
import { auditDetailText } from "@/lib/audit-detail";
import { formatMoney } from "@/lib/format";

/** Steps whose detail only says which order this is, or repeats the step itself. */
const NOTHING_NEW = new Set([
  "CREATE_INVOICE",
  "CONVERT_QUOTATION",
  "CREATE_PURCHASE_ORDER",
  "CREATE_ADJUSTMENT_NOTE",
  "ACCEPT_QUOTATION",
  "CREATE_ADJUSTMENT_REQUEST",
  "APPROVE_ADJUSTMENT_REQUEST",
  "POST_JOURNAL_ENTRY",
  "REVERSE_JOURNAL_ENTRY",
  "SAVE_OPENING_BALANCES",
]);

/**
 * The second line of a history entry: what the audit log says about the step,
 * less what the page shows already. A note is shown as it was written.
 */
export function historyDetail(event: Pick<HistoryEvent, "action" | "detail">, locale: "th" | "en"): string {
  if (event.action === "ADD_NOTE") return event.detail;
  if (NOTHING_NEW.has(event.action)) return "";
  const file = /^(?:attached|removed) (.*) \(\d+ bytes, sha256 \w+\)/s.exec(event.detail);
  if (file) return file[1];
  return auditDetailText(event.detail, locale)
    .replace(/(?: หัก ณ ที่จ่าย|, WHT) 0\.00/, "")
    .replace(/(?<![\w.,-])\d{4,}\.\d{2}(?![\d%])/g, (amount) => formatMoney(amount, ""))
    .trim();
}
