"use client";

import * as React from "react";
import Link from "next/link";

import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Banner, ErrorState, LoadingState } from "@/components/ui/states";
import type { ReportBasis } from "@/lib/api/schemas/gl-reports";
import { useI18n } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { Help, type Term } from "../help";
import { accountName } from "../parts";

/** Pieces shared by the tabs of the Accounting reports page. */

export const CARD = "rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)]";
export const CELL = "px-3 py-2 align-top";
export const HEAD = "text-[12px] font-semibold text-[var(--muted)]";

/** An amount without the currency sign; nothing for zero, so the figures stand out. */
export function Amount({ value, zero = false, className }: { value: string; zero?: boolean; className?: string }) {
  return Number(value) === 0 && !zero ? null : <MoneyDisplay value={value} symbol="" className={className} />;
}

/** A balance (debit less credit) the way accountants write it: the amount and its side. */
export function Balance({ value }: { value: string }) {
  const side = Number(value);
  return (
    <span className="whitespace-nowrap">
      <MoneyDisplay value={value.replace(/^-/, "")} symbol="" />
      {side === 0 ? null : <span className="ml-1 text-[11px] text-[var(--muted)]">{side > 0 ? "Dr" : "Cr"}</span>}
    </span>
  );
}

/** An account in a report; opens its ledger. */
export function AccountLink({
  account,
  onOpen,
}: {
  account: { id: number; code: string; name_th: string; name_en: string | null; is_group: boolean };
  onOpen: (id: number) => void;
}) {
  const { locale } = useI18n();
  const content = (
    <>
      <span className="mono mr-1 text-[12px] text-[var(--muted)]">{account.code}</span>{" "}
      {accountName(account, locale)}
    </>
  );
  if (account.is_group) return <span className="font-semibold">{content}</span>;
  return (
    <button type="button" className="text-left underline-offset-2 hover:underline" onClick={() => onOpen(account.id)}>
      {content}
    </button>
  );
}

/** What is still missing from the ledger, with the place to put it right. */
export function BasisNote({ basis }: { basis: ReportBasis }) {
  const { t } = useI18n();
  const items: [string, string, string][] = [];
  if (!basis.posting_enabled) items.push([t("glReports.postingOff"), "/accounting-setup?tab=posting", t("posting.goToSetup")]);
  if (basis.missing_documents > 0) {
    items.push([t("glReports.missing", { n: basis.missing_documents }), "/journal?tab=waiting", t("posting.goToJournal")]);
  }
  if (!basis.opening_balances) items.push([t("glReports.noOpening"), "/accounting-setup?tab=opening", t("glReports.goToOpening")]);
  if (items.length === 0) return null;
  return (
    <Banner tone="warning" title={t("glReports.incomplete")}>
      <ul className="flex flex-col gap-1">
        {items.map(([text, href, link]) => (
          <li key={href}>
            {text}{" "}
            <Link href={href} className="whitespace-nowrap underline">
              {link}
            </Link>
          </li>
        ))}
      </ul>
    </Banner>
  );
}

/** Loading, error, or the report with a line on what it shows. */
export function ReportFrame<Data>({
  query,
  about,
  children,
}: {
  query: { data: Data | undefined; isLoading: boolean; isFetching: boolean; error: unknown; refetch: () => unknown };
  about: string;
  children: (data: Data) => React.ReactNode;
}) {
  const { t } = useI18n();
  if (query.isLoading) return <LoadingState label={t("pages.loadingAccountingReports")} />;
  if (query.error || query.data === undefined) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  return (
    <div className="flex flex-col gap-4" aria-busy={query.isFetching}>
      <p className="max-w-[80ch] text-[12.5px] text-[var(--muted)]">{about}</p>
      {children(query.data)}
    </div>
  );
}

export function Figure({ label, help, children, strong }: { label: string; help?: Term; children: React.ReactNode; strong?: boolean }) {
  return (
    <div className={cn(CARD, "min-w-0 px-3 py-2")}>
      <dt className="text-[12px] text-[var(--muted)]">
        {label}
        {help ? <Help term={help} /> : null}
      </dt>
      <dd className={cn("tnum mt-[2px] text-[15px]", strong && "font-semibold")}>{children}</dd>
    </div>
  );
}
