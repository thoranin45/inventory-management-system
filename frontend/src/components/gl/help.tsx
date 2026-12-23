"use client";

import * as React from "react";
import * as Popover from "@radix-ui/react-popover";
import { CircleHelp } from "lucide-react";

import { useI18n } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { cn } from "@/lib/utils";

/**
 * Accounting words and the label each one has on the screen. What a word means
 * and its example are in the dictionaries (`terms.<word>`, `terms.<word>_ex`).
 */
const TERMS = {
  asset: "gl.typeAsset",
  liability: "gl.typeLiability",
  equity: "gl.typeEquity",
  revenue: "gl.typeRevenue",
  expense: "gl.typeExpense",
  grossProfit: "glReports.grossProfit",
  netProfit: "glReports.netProfit",
  debit: "posting.debit",
  credit: "posting.credit",
  brought: "glReports.brought",
  reversal: "posting.reversal",
  salesVat: "glReports.salesVat",
  purchaseVat: "glReports.purchaseVat",
  vatPayable: "glReports.vatPayable",
  wht: "glReports.tabWht",
} as const satisfies Record<string, MessageKey>;

export type Term = keyof typeof TERMS;

/** A small question mark after a word; opens one or two plain sentences and an example. */
export function Help({ term }: { term: Term }) {
  const { t } = useI18n();
  const name = t(TERMS[term]);
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={t("terms.what", { name })}
          className="-my-1 inline-grid h-6 w-6 flex-none place-items-center rounded-full align-middle text-[var(--muted)] hover:text-[var(--accent)]"
        >
          <CircleHelp aria-hidden className="h-[14px] w-[14px]" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label={name}
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="wc-popover wc-menu z-[95] flex w-[min(320px,calc(100vw-16px))] flex-col gap-1 p-3 text-[13px] leading-[1.55]"
        >
          <p className="font-semibold">{name}</p>
          <p>{t(`terms.${term}`)}</p>
          <p className="text-[var(--muted)]">
            {t("terms.example")} {t(`terms.${term}_ex`)}
          </p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The words of a table whose headings repeat or are hidden on a phone. */
export function Words({ terms, className }: { terms: Term[]; className?: string }) {
  const { t } = useI18n();
  return (
    <p className={cn("flex flex-wrap items-center gap-x-3 text-[12.5px] text-[var(--muted)]", className)}>
      <span>{t("terms.words")}</span>
      {terms.map((term) => (
        <span key={term} className="inline-flex items-center">
          {t(TERMS[term])}
          <Help term={term} />
        </span>
      ))}
    </p>
  );
}
