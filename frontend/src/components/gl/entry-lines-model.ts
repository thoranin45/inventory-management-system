import type { ComboboxItem } from "@/components/ui/combobox";
import type { JournalEntryDetail, JournalLineInput, OpeningSuggestion, PostingRole, PostingSetup } from "@/lib/api/schemas/gl";
import { padScale, subtractDecimals, sumDecimals } from "@/lib/decimal";
import type { MessageKey } from "@/lib/i18n/translate";

/** GL2: the lines of an entry while someone types them (manual entries and opening balances). */

export interface DraftLine {
  key: string;
  /** "" until an account is chosen */
  accountId: string;
  description: string;
  customer: ComboboxItem | null;
  supplier: ComboboxItem | null;
  debit: string;
  credit: string;
}

const ZERO = "0.00";
const AMOUNT = /^\d{1,12}(\.\d{1,2})?$/;
let lastKey = 0;

export function newLine(values: Partial<Omit<DraftLine, "key">> = {}): DraftLine {
  lastKey += 1;
  return { key: `l${lastKey}`, accountId: "", description: "", customer: null, supplier: null, debit: "", credit: "", ...values };
}

/** "1,250.5" -> "1250.50"; "" -> "0.00"; null when it isn't an amount. */
export function parseAmount(text: string): string | null {
  const plain = text.replace(/[,\s]/g, "");
  if (plain === "") return ZERO;
  return AMOUNT.test(plain) ? padScale(plain, 2) : null;
}

const typed = (line: DraftLine) =>
  line.accountId !== "" || line.debit !== "" || line.credit !== "" || line.description.trim() !== "" || !!line.customer || !!line.supplier;

export function totalsOf(lines: DraftLine[]): { debit: string; credit: string; difference: string } {
  const debit = sumDecimals(lines.map((line) => parseAmount(line.debit) ?? ZERO), 2);
  const credit = sumDecimals(lines.map((line) => parseAmount(line.credit) ?? ZERO), 2);
  return { debit, credit, difference: subtractDecimals(debit, credit, 2) };
}

/** A new line that makes the two sides equal. */
export function balancingLine(lines: DraftLine[], accountId = ""): DraftLine {
  const { difference } = totalsOf(lines);
  return difference.startsWith("-")
    ? newLine({ accountId, debit: difference.slice(1) })
    : newLine({ accountId, credit: difference });
}

export interface LineErrors {
  account?: MessageKey;
  amount?: MessageKey;
}

/** What is wrong with one line; a line nobody touched is ignored. The server checks everything again. */
export function lineErrors(line: DraftLine): LineErrors {
  if (!typed(line)) return {};
  const errors: LineErrors = {};
  if (line.accountId === "") errors.account = "entry.errAccount";
  const amounts = [parseAmount(line.debit), parseAmount(line.credit)];
  if (amounts.includes(null)) errors.amount = "entry.errAmountFormat";
  else if (amounts.filter((amount) => amount !== ZERO).length !== 1) errors.amount = "entry.errOneSide";
  return errors;
}

/** The first thing that keeps the lines as a whole from being posted. */
export function linesProblem(lines: DraftLine[]): MessageKey | null {
  const used = lines.filter(typed);
  if (used.some((line) => Object.keys(lineErrors(line)).length > 0)) return "entry.errLines";
  if (used.length < 2) return "entry.errTwoLines";
  return totalsOf(used).difference === ZERO ? null : "entry.errBalance";
}

export function toLineInputs(lines: DraftLine[]): JournalLineInput[] {
  return lines.filter(typed).map((line) => ({
    account_id: Number(line.accountId),
    debit: parseAmount(line.debit) ?? ZERO,
    credit: parseAmount(line.credit) ?? ZERO,
    description: line.description.trim() || null,
    customer_id: line.customer?.id ?? null,
    supplier_id: line.supplier?.id ?? null,
  }));
}

type SavedLine = Pick<
  OpeningSuggestion["lines"][number],
  "account_id" | "debit" | "credit" | "customer_id" | "customer_name" | "supplier_id" | "supplier_name"
> & { description?: string | null };

const party = (id: number | null, name: string | null) => (id === null ? null : { id, label: name ?? `#${id}` });

function fromSaved(line: SavedLine): DraftLine {
  return newLine({
    accountId: String(line.account_id),
    description: line.description ?? "",
    customer: party(line.customer_id, line.customer_name),
    supplier: party(line.supplier_id, line.supplier_name),
    debit: line.debit === ZERO ? "" : line.debit,
    credit: line.credit === ZERO ? "" : line.credit,
  });
}

export function linesOfEntry(entry: JournalEntryDetail): DraftLine[] {
  return entry.lines.map(fromSaved);
}

const roleAccount = (setup: PostingSetup, role: PostingRole) =>
  String(setup.rules.find((rule) => rule.role === role)?.account_id ?? "");

/** Whose balance an account holds: trade receivables are kept per customer, payables per supplier. */
export function partyOf(setup: PostingSetup, accountId: string): "customer" | "supplier" | null {
  if (accountId === "") return null;
  if (accountId === roleAccount(setup, "TRADE_RECEIVABLE")) return "customer";
  if (accountId === roleAccount(setup, "TRADE_PAYABLE") || accountId === roleAccount(setup, "GOODS_NOT_INVOICED")) return "supplier";
  return null;
}

/** The account the unexplained rest of the opening balances is parked on. */
export function clearingAccount(setup: PostingSetup): string {
  return roleAccount(setup, "OPENING_STOCK");
}

const FROM_DOCUMENTS: PostingRole[] = ["TRADE_RECEIVABLE", "INVENTORY", "TRADE_PAYABLE", "GOODS_NOT_INVOICED"];

/** Put the balances worked out from documents in place of the lines on the same accounts; other lines stay. */
export function withSuggestion(lines: DraftLine[], suggestion: OpeningSuggestion, setup: PostingSetup): DraftLine[] {
  const replaced = new Set(FROM_DOCUMENTS.map((role) => roleAccount(setup, role)));
  return [...suggestion.lines.map(fromSaved), ...lines.filter((line) => typed(line) && !replaced.has(line.accountId))];
}
