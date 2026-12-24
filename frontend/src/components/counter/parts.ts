import { isApiError } from "@/lib/api/errors";
import { formatMoney } from "@/lib/format";
import type { MessageKey, MessageVars } from "@/lib/i18n/translate";
import { shortStockMessage } from "@/lib/order-copy";

type T = (key: MessageKey, vars?: MessageVars) => string;

/** Sizes on this page are in rem: app/globals.css makes the root size follow the window (.wc-counter). */
export const PRESS =
  "rounded-[var(--r-md)] border border-[var(--border-strong)] bg-[var(--surface)] font-medium transition-colors duration-200 hover:border-[var(--accent)] hover:bg-[var(--accent-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:pointer-events-none disabled:opacity-50";
export const MAIN_PRESS =
  "flex min-h-[4.25rem] flex-none items-center justify-center gap-3 rounded-[var(--r-lg)] bg-[var(--primary)] px-5 text-[1.25rem] font-semibold text-[var(--primary-fg)] shadow-[0_12px_24px_-14px_var(--primary)] transition-[background-color,box-shadow,color,filter] duration-200 hover:brightness-[1.07] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:pointer-events-none disabled:bg-[var(--surface-sunken)] disabled:text-[var(--muted)] disabled:shadow-none";
/** The button that goes on, in a dialog. */
export const GO_PRESS =
  "min-h-11 rounded-[var(--r-md)] bg-[var(--primary)] px-5 font-semibold text-[var(--primary-fg)] transition-[filter,opacity] duration-200 hover:brightness-[1.07] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:pointer-events-none disabled:opacity-50";
export const FIELD =
  "h-[3.25rem] w-full rounded-[var(--r-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-[1.0625rem] transition-colors duration-200 placeholder:text-[var(--faint)] focus-visible:outline-2 focus-visible:outline-[var(--focus)] disabled:opacity-60";
export const ALERT = "wc-view-in rounded-[var(--r-md)] bg-[var(--danger-subtle)] px-4 py-2.5 text-[var(--danger)]";
export const CARD = "rounded-[var(--r-lg)] border border-[var(--border)] bg-[var(--surface)] shadow-[var(--counter-shadow)]";

/** A dialog over the counter: its texts grow with the page too, and a tall one stays clear of the strip of the test site. */
export const DIALOG = "p-6 text-[1rem] leading-[1.45] [&>h2]:pr-8 [&>h2]:text-[1.25rem]! [&>p]:text-[0.9375rem]!";
export const TALL_DIALOG = "h-[min(46rem,calc(100dvh-2*var(--env-banner-h)-1.5rem))] max-h-none gap-4 overflow-hidden";

export const baht = (value: string) => formatMoney(value, "");

/** No answer, or one that says nothing about the sale: it may have been made. */
export const isUnsure = (error: unknown) =>
  !isApiError(error) || error.kind === "network" || error.kind === "parse" || error.status >= 500;

const NAMED: [RegExp, MessageKey][] = [
  [/^The prices have changed: this bill is now ([\d.]+)/, "counter.errPrices"],
  [/^(.*) has no price yet$/s, "counter.errNoPrice"],
  [/^The units of (.*) have changed/s, "counter.errUnits"],
  [/^A product in this bill is no longer sold/, "counter.errGone"],
  [/^Customer not found/, "counter.errCustomer"],
  [/^Too many requests/, "counter.errBusy"],
  [/^Open a shift first/, "counter.errNoShift"],
  [/^A shift is already open/, "counter.errShiftOpen"],
  [/^Shift not found/, "counter.shiftGone"],
  [/^An admin must approve this/, "counter.errNeedsApproval"],
  [/^The approval (is no longer valid|was for something else)/, "counter.errApprovalOld"],
  [/^Only an admin can approve this/, "counter.errNotAdmin"],
  [/^The admin's name or password is wrong/, "counter.errPassword"],
  [/^(.*): the discount is more than its price/s, "counter.errDiscountLine"],
  [/^The discount is more than the bill/, "counter.discountCheck"],
  [/^No counter sale has this receipt number/, "counter.errNoReceipt"],
  [/^This sale was cancelled/, "counter.refundVoided"],
  [/^(.*): only [\d.]+ can still come back/s, "counter.errOnlyLeft"],
  [/^The money to give back is/, "counter.errRefundAmount"],
  [/^This request id was already used for something else/, "counter.errUsed"],
];

/** Why it was refused, one line each. What is not known here is shown as it was sent. */
export function refusal(t: T, error: unknown): string[] {
  const message = isApiError(error) ? error.userMessage : "";
  const short = shortStockMessage(message);
  if (short) return [t("counter.errShort"), ...(short.lines ?? []).map((l) => t(l.key, l.vars))];
  for (const [pattern, key] of NAMED) {
    const found = pattern.exec(message);
    if (found) return [t(key, { what: key === "counter.errPrices" ? baht(found[1]) : (found[1] ?? "") })];
  }
  return [message || t("common.somethingWrong")];
}
