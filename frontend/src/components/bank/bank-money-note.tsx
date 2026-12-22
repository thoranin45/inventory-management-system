"use client";

import * as React from "react";

import { Banner } from "@/components/ui/states";
import type { BankMoney } from "@/lib/api/schemas/bank";
import { compareDecimals } from "@/lib/decimal";
import { formatDocDate, formatMoney } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";

/** True when there is no bank transaction, or the amount entered is exactly its amount. */
export const isBankAmount = (bank: BankMoney | null | undefined, cash: string) =>
  !bank || compareDecimals(cash, bank.amount) === 0;

/** On a form opened from a bank transaction: which money this is, and whether the amounts add up to it. */
export function BankMoneyNote({ bank, cash }: { bank: BankMoney; cash?: string }) {
  const { t, locale } = useI18n();
  const off = cash !== undefined && !isBankAmount(bank, cash);
  return (
    <Banner
      tone="info"
      title={t("bank.forTransaction", { amount: formatMoney(bank.amount), date: formatDocDate(bank.day, locale) })}
    >
      {bank.description ? <p className="break-words text-[12.5px] text-[var(--muted)]">{bank.description}</p> : null}
      {off ? <p className="mt-1">{t("bank.mustAddUp", { amount: formatMoney(bank.amount), entered: formatMoney(cash) })}</p> : null}
    </Banner>
  );
}
