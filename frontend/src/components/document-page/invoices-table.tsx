"use client";

import * as React from "react";

import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { DocLink } from "./doc-trail";
import { LinesCard, TD, TH, type FootLine } from "./goods-table";

export interface InvoiceLine {
  id: number;
  invoiceId: number;
  number: string | null | undefined;
  /** when it was issued, or is due */
  under: React.ReactNode;
  /** one for each of `columns` */
  cells: React.ReactNode[];
}

/** The invoices that a receipt paid, or that a billing note asks to be paid. On a phone the columns before the last go under the number. */
export function InvoicesTable({ title, rows, columns, foot, note }: { title: string; rows: InvoiceLine[]; columns: string[]; foot: FootLine[]; note?: React.ReactNode }) {
  const t = useT();
  const last = columns.length - 1;
  const wide = (i: number) => i < last && "hidden @min-[600px]:table-cell";
  return (
    <LinesCard title={title} foot={foot} note={note}>
      <thead>
        <tr className="border-b border-[var(--border)]">
          <th scope="col" className={cn(TH, "pl-5 text-left")}>
            {t("docPage.kind_INVOICE")}
          </th>
          {columns.map((c, i) => (
            <th key={c} scope="col" className={cn(TH, wide(i), i === last && "pr-5")}>
              {c}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id} className="border-b border-[var(--border)]">
            <td className="py-3 pl-5 pr-2 align-top">
              <DocLink stop={{ kind: "INVOICE", id: row.invoiceId }} className="mono font-medium underline underline-offset-2">
                {row.number ?? `#${row.invoiceId}`}
              </DocLink>
              <div className="text-[12px] text-[var(--muted)] empty:hidden">{row.under}</div>
              {row.cells.slice(0, last).map((cell, i) =>
                cell ? (
                  <div key={columns[i]} className="text-[12px] @min-[600px]:hidden">
                    <span className="text-[var(--muted)]">{columns[i]}</span> {cell}
                  </div>
                ) : null,
              )}
            </td>
            {row.cells.map((cell, i) => (
              <td key={columns[i]} className={cn(TD, "whitespace-nowrap", wide(i), i === last && "pr-5 font-medium")}>
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </LinesCard>
  );
}
