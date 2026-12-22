"use client";

import * as React from "react";

import { MINUS, formatMoney } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";

/** Money in with a plus, money out with a minus: never by colour alone. */
export function SignedMoney({ direction, amount, className }: { direction: "IN" | "OUT"; amount: string; className?: string }) {
  const { t } = useI18n();
  const into = direction === "IN";
  return (
    <span className={cn("money whitespace-nowrap", into && "text-[var(--success)]", className)} data-raw={amount}>
      <span className="sr-only">{t(into ? "bank.moneyIn" : "bank.moneyOut")} </span>
      {into ? "+" : MINUS}
      {formatMoney(amount)}
    </span>
  );
}
