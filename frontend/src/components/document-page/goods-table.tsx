"use client";

import * as React from "react";

import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";

/** How far the goods are: picked, packed, received. A column of its own, or none. */
export interface GoodsColumn {
  label: string;
  /** as in the order: complete, part of it, nothing yet */
  cell: (row: number) => { text: React.ReactNode; state: "all" | "part" | "none" };
}

export interface GoodsRow {
  id: number;
  name: string;
  /** the product code, its lots, how it is tracked */
  under?: React.ReactNode;
  ordered: React.ReactNode;
  price: React.ReactNode;
  total: React.ReactNode;
}

const PROGRESS = { all: "font-medium text-[var(--success)]", part: "font-medium text-[var(--warning)]", none: "text-[var(--muted)]" };
export const TH = "px-2 py-3 text-right text-[12px] font-medium text-[var(--muted)]";
export const TD = "px-2 py-3 text-right align-top";

/** What the lines come to. */
export interface FootLine {
  label: string;
  value: React.ReactNode;
  /** the last line always is */
  strong?: boolean;
}

/** The lines of a document in a card, with what they come to under them. */
export function LinesCard({ title, foot, note, children }: { title: string; foot: FootLine[]; note?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="@container overflow-hidden rounded-[var(--r-lg)] border border-[var(--border)] bg-[var(--surface)]">
      <table className="tnum w-full border-collapse text-[13px]">{children}</table>
      {/* not table feet: the label may be wider than the columns above it */}
      <dl className="tnum flex flex-col items-end gap-1 px-5 py-3 text-[13px]">
        {foot.map((f, i) => (
          <div key={f.label} className={cn("flex items-baseline gap-6", f.strong || i === foot.length - 1 ? "font-semibold" : "text-[var(--muted)]")}>
            <dt>{f.label}</dt>
            <dd className="min-w-[96px] text-right">{f.value}</dd>
          </div>
        ))}
      </dl>
      {note ? <p className="border-t border-[var(--border)] px-5 py-3 text-[12px] text-[var(--muted)]">{note}</p> : null}
    </section>
  );
}

/** The goods of a document. On a phone the quantity and the price go under the name. */
export function GoodsTable({
  title,
  quantity,
  rows,
  columns = [],
  foot,
  note,
}: {
  /** "Goods" unless there is more than goods in it */
  title?: string;
  /** "Ordered" unless it is not an order */
  quantity?: string;
  rows: GoodsRow[];
  columns?: GoodsColumn[];
  foot: FootLine[];
  note?: React.ReactNode;
}) {
  const t = useT();
  const heading = title ?? t("docPage.goods");
  return (
    <LinesCard title={heading} foot={foot} note={note}>
      <thead>
        <tr className="border-b border-[var(--border)]">
          <th scope="col" className={cn(TH, "pl-5 text-left")}>
            {heading}
          </th>
          <th scope="col" className={cn(TH, "hidden @min-[600px]:table-cell")}>
            {quantity ?? t("docPage.colOrdered")}
          </th>
          {columns.map((c) => (
            <th key={c.label} scope="col" className={TH}>
              {c.label}
            </th>
          ))}
          <th scope="col" className={cn(TH, "hidden @min-[600px]:table-cell")}>
            {t("docPage.colPrice")}
          </th>
          <th scope="col" className={cn(TH, "pr-5")}>
            {t("docPage.colTotal")}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={row.id} className="border-b border-[var(--border)]">
            <td className="py-3 pl-5 pr-2 align-top">
              <div className="font-medium">{row.name}</div>
              {/* its line is there before the product codes are */}
              {row.under ? <div className="min-h-[1.5em] text-[12px] text-[var(--muted)]">{row.under}</div> : null}
              <div className="mt-1 text-[12px] @min-[600px]:hidden">
                {row.ordered} × {row.price}
              </div>
            </td>
            <td className={cn(TD, "hidden @min-[600px]:table-cell")}>{row.ordered}</td>
            {columns.map((c) => {
              const { text, state } = c.cell(i);
              return (
                <td key={c.label} className={cn(TD, PROGRESS[state])}>
                  {text}
                </td>
              );
            })}
            <td className={cn(TD, "hidden whitespace-nowrap @min-[600px]:table-cell")}>{row.price}</td>
            <td className={cn(TD, "whitespace-nowrap pr-5 font-medium")}>{row.total}</td>
          </tr>
        ))}
      </tbody>
    </LinesCard>
  );
}
