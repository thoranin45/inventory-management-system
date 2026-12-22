"use client";

import * as React from "react";
import Link from "next/link";

import { MoneyDisplay } from "@/components/ui/quantity-display";
import { compareDecimals, isZero } from "@/lib/decimal";
import { useI18n } from "@/lib/i18n/client";
import { useGlAccounts } from "@/lib/query/gl";
import { useBalanceSheet } from "@/lib/query/gl-reports";
import { accountName } from "./parts";

/** The balance of every cash and bank account at the end of a day; one that is off only while it still holds money. */
export function useMoneyLeft(asOf: string) {
  const chart = useGlAccounts();
  const sheet = useBalanceSheet({ as_of: asOf });
  const amounts = new Map(sheet.data?.asset.rows.map((row) => [row.id, row.amount]));
  const accounts = (chart.data ?? [])
    .map((account) => ({ ...account, amount: amounts.get(account.id) ?? "0.00" }))
    .filter((account) => account.is_money && (account.is_active || !isZero(account.amount)));
  return { queries: [chart, sheet], accounts, basis: sheet.data?.basis };
}

export function MoneyAccounts({ accounts }: { accounts: ReturnType<typeof useMoneyLeft>["accounts"] }) {
  const { t, locale } = useI18n();
  return (
    <ul className="flex flex-col gap-1 text-[13px]">
      {accounts.map((account) => (
        <li key={account.id}>
          <div className="flex items-baseline justify-between gap-3">
            <Link href={`/accounting-reports?tab=ledger&account=${account.id}`} className="min-w-0 underline-offset-2 hover:underline">
              {accountName(account, locale)}
            </Link>
            <MoneyDisplay value={account.amount} />
          </div>
          {compareDecimals(account.amount, "0") < 0 ? (
            <p className="text-[12.5px] text-[var(--warning)]">{t("ownerSummary.moneyNegative")}</p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
