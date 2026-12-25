"use client";

import * as React from "react";
import Link from "next/link";
import { Banknote, ClipboardList, FileMinus, FileText, ReceiptText, ShoppingCart } from "lucide-react";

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
};

const TONE: Record<Tone, string> = {
  good: "text-[var(--success)]",
  wait: "text-[var(--warning)]",
  bad: "text-[var(--danger)]",
  plain: "text-[var(--muted)]",
};

const TILE =
  "flex min-h-[56px] min-w-0 items-center gap-3 rounded-[var(--r-md)] border border-[var(--border-strong)] bg-[var(--surface)] py-2 pl-3 pr-4 text-left text-[13px] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-subtle)] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)] max-[559.98px]:w-full";

function TileText({ icon: Icon, label, number, state, tone = "plain" }: { icon: Icon; label: string; number?: string; state: string; tone?: Tone }) {
  return (
    <>
      <Icon aria-hidden className="h-6 w-6 flex-none text-[var(--accent)]" />
      <span className="flex min-w-0 flex-col">
        <span className="font-semibold">
          {label}
          {number ? <span className="mono ml-2 font-normal text-[var(--muted)]">{number}</span> : null}
        </span>
        <span className={cn("tnum font-medium", TONE[tone])}>{state}</span>
      </span>
    </>
  );
}

/** The documents this one was made from, or that were made from it: each with its number and where it stands. */
export function LinkedDocuments({ links, children }: { links: readonly LinkedDocument[]; children?: React.ReactNode }) {
  const t = useT();
  return (
    <section aria-label={t("docPage.linked")} className="flex flex-wrap gap-[10px] empty:hidden">
      {links.map((link) => {
        const { text, tone } = linkedState(t, link);
        return (
          <DocLink key={`${link.kind}-${link.id}`} stop={link} className={TILE}>
            <TileText icon={ICON[link.kind]} label={t(KIND_LABEL[link.kind])} number={linkedNumber(t, link)} state={text} tone={tone} />
          </DocLink>
        );
      })}
      {children}
    </section>
  );
}

type Tile = React.ComponentProps<typeof TileText>;

/** A place of work on an order that is not a document: picking, packing, receiving. */
export function LinkedPlace({ href, ...text }: { href: string } & Tile) {
  return (
    <Link href={href} className={TILE}>
      <TileText {...text} />
    </Link>
  );
}

export function LinkedButton({ onClick, ...text }: { onClick: () => void } & Tile) {
  return (
    <button type="button" onClick={onClick} className={TILE}>
      <TileText {...text} />
    </button>
  );
}
