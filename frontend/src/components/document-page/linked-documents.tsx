"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowLeftRight,
  Banknote,
  ChevronRight,
  ClipboardList,
  ClipboardPen,
  FileMinus,
  FileText,
  NotebookText,
  ReceiptText,
  ShoppingCart,
} from "lucide-react";

import type { DocKind, LinkedDocument } from "@/lib/api/schemas/document-trail";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { DocLink } from "./doc-trail";
import { KIND_LABEL, linkedNumber, linkedState, type Tone } from "./kinds";

type Icon = React.ComponentType<{ className?: string }>;

const ICON: Record<DocKind, Icon> = {
  SALES_ORDER: ShoppingCart,
  PURCHASE_ORDER: ShoppingCart,
  QUOTATION: FileText,
  INVOICE: ReceiptText,
  ADJUSTMENT_NOTE: FileMinus,
  BILLING_NOTE: ClipboardList,
  PAYMENT_RECEIPT: Banknote,
  SUPPLIER_BILL: ReceiptText,
  PAYMENT_VOUCHER: Banknote,
  TRANSFER: ArrowLeftRight,
  STOCK_ADJUSTMENT: ClipboardPen,
  JOURNAL_ENTRY: NotebookText,
};

const TONE: Record<Tone, string> = {
  good: "text-[var(--success)]",
  wait: "text-[var(--warning)]",
  bad: "text-[var(--danger)]",
  plain: "text-[var(--muted)]",
};

const LINE =
  "group flex min-h-[52px] w-full min-w-0 items-center gap-3 px-4 py-2 text-left text-[13px] transition-colors hover:bg-[var(--accent-subtle)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)]";

function LineText({ icon: Icon, label, number, state, tone = "plain" }: { icon: Icon; label: string; number?: string; state: string; tone?: Tone }) {
  return (
    <>
      <Icon aria-hidden className="h-5 w-5 flex-none text-[var(--accent)]" />
      <span className="flex min-w-min flex-1 flex-col">
        <span className="font-medium">{label}</span>
        {number ? <span className="mono whitespace-nowrap text-[12px] text-[var(--muted)]">{number}</span> : null}
      </span>
      <span className={cn("tnum min-w-0 text-right text-[12px] font-medium", TONE[tone])}>{state}</span>
      <ChevronRight aria-hidden className="h-4 w-4 flex-none text-[var(--muted)] transition-transform group-hover:translate-x-[2px]" />
    </>
  );
}

/** The documents this one was made from, or that were made from it: each with its number and where it stands. */
export function LinkedDocuments({ links, children }: { links: readonly LinkedDocument[]; children?: React.ReactNode }) {
  const t = useT();
  const places = React.Children.toArray(children);
  if (links.length === 0 && places.length === 0) return null;
  return (
    <section aria-label={t("docPage.linked")} className="overflow-hidden rounded-[var(--r-lg)] border border-[var(--border)] bg-[var(--surface)] pb-1">
      <h2 className="px-4 pb-1 pt-3 text-[14px] font-semibold">{t("docPage.linked")}</h2>
      <ul className="divide-y divide-[var(--border)]">
        {links.map((link) => {
          const { text, tone } = linkedState(t, link);
          return (
            <li key={`${link.kind}-${link.id}`}>
              <DocLink stop={link} className={LINE}>
                <LineText icon={ICON[link.kind]} label={t(KIND_LABEL[link.kind])} number={linkedNumber(t, link)} state={text} tone={tone} />
              </DocLink>
            </li>
          );
        })}
        {places.map((place, i) => (
          <li key={i}>{place}</li>
        ))}
      </ul>
    </section>
  );
}

type Line = React.ComponentProps<typeof LineText>;

/** A place of work on an order that is not a document: picking, packing, receiving. */
export function LinkedPlace({ href, ...text }: { href: string } & Line) {
  return (
    <Link href={href} className={LINE}>
      <LineText {...text} />
    </Link>
  );
}

export function LinkedButton({ onClick, ...text }: { onClick: () => void } & Line) {
  return (
    <button type="button" onClick={onClick} className={LINE}>
      <LineText {...text} />
    </button>
  );
}
