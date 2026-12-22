import type { AccountType, GlAccount, JournalLineInput, QuickEntry } from "@/lib/api/schemas/gl";

/** Money in and out in plain words: what someone fills in, and the two lines it stands for. */

export const MONEY_TABS = ["PAY", "RECEIVE", "MOVE"] as const;
export type MoneyTab = (typeof MONEY_TABS)[number];

export const moneyAccounts = (chart: GlAccount[]) => chart.filter((a) => a.is_money && a.is_active);

/** Costs and income come first: that is what people look for most. */
const TYPE_ORDER: AccountType[] = ["EXPENSE", "REVENUE", "EQUITY", "LIABILITY", "ASSET"];

export function entriesOf(entries: QuickEntry[], direction: QuickEntry["direction"]): QuickEntry[] {
  return entries
    .filter((entry) => entry.direction === direction)
    .sort((a, b) => TYPE_ORDER.indexOf(a.account_type) - TYPE_ORDER.indexOf(b.account_type) || a.account_code.localeCompare(b.account_code) || a.id - b.id);
}

/**
 * Debit first. Paying: what it was for is debited, the cash or bank account
 * credited. Receiving is the other way round. A move debits the account the
 * money went to.
 */
export function linesFor(tab: MoneyTab, moneyId: number, otherId: number, amount: string): JournalLineInput[] {
  const [debit, credit] = tab === "RECEIVE" ? [moneyId, otherId] : [otherId, moneyId];
  const line = { description: null, customer_id: null, supplier_id: null };
  return [
    { ...line, account_id: debit, debit: amount, credit: "0.00" },
    { ...line, account_id: credit, debit: "0.00", credit: amount },
  ];
}
