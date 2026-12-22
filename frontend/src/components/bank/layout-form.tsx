"use client";

import * as React from "react";

import { Field } from "@/components/gl/parts";
import { Select } from "@/components/ui/select";
import { LAYOUT_COLUMNS, type LayoutColumn, type StatementLayout } from "@/lib/api/schemas/bank";
import { useI18n } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { columnLetter } from "./bank-copy";

/** What someone has chosen so far; the date may still be missing. */
export type LayoutDraft = Omit<StatementLayout, "date"> & { date: number | null };

export const EMPTY_LAYOUT: LayoutDraft = {
  header_row: 1, date: null, time: null, money_in: null, money_out: null, amount: null, side: null, balance: null, description: [],
};

/** Enough is chosen to read the file. The server checks the rest. */
export const completeLayout = (draft: LayoutDraft): StatementLayout | null =>
  draft.date !== null && (draft.amount !== null || draft.money_in !== null || draft.money_out !== null)
    ? { ...draft, date: draft.date }
    : null;

/** Bank files often carry empty columns to the right: they are left out, unless one is chosen. */
function usedColumns(head: string[][], draft: LayoutDraft): number {
  const filled = head.map((row) => row.findLastIndex(Boolean));
  return 1 + Math.max(...filled, ...LAYOUT_COLUMNS.map((column) => draft[column] ?? -1), ...draft.description);
}

/** Which column of the bank's file is which. ``head`` is the first rows of the file as text. */
export function LayoutForm({ head, draft, onChange }: { head: string[][]; draft: LayoutDraft; onChange: (draft: LayoutDraft) => void }) {
  const { t } = useI18n();
  const labels = (head[draft.header_row - 1] ?? []).slice(0, usedColumns(head, draft));
  const [oneColumn, setOneColumn] = React.useState(draft.amount !== null);
  const options = labels.map((label, i) => ({ value: String(i), code: columnLetter(i), label: label || t("bank.noColumnName") }));
  const pick = (column: LayoutColumn, required = false) => (
    <Field key={column} id={`layout-${column}`} label={t(`bank.col_${column}`)}>
      <Select
        id={`layout-${column}`}
        value={draft[column] === null ? "" : String(draft[column])}
        onChange={(value) => onChange({ ...draft, [column]: value === "" ? null : Number(value) })}
        placeholder={t("bank.chooseColumn")}
        options={required ? options : [{ value: "", label: t("bank.noColumn") }, ...options]}
      />
    </Field>
  );
  const pickWay = (one: boolean) => {
    setOneColumn(one);
    onChange({ ...draft, money_in: null, money_out: null, amount: null, side: null });
  };
  return (
    <div className="flex flex-col gap-4">
      <Field id="layout-row" label={t("bank.headerRow")} hint={t("bank.headerRowHint")}>
        <Select
          id="layout-row"
          value={String(draft.header_row)}
          onChange={(value) => onChange({ ...draft, header_row: Number(value) })}
          describedBy="layout-row-note"
          options={head.map((row, i) => ({
            value: String(i + 1),
            code: String(i + 1),
            label: row.filter(Boolean).join(" · ").slice(0, 90) || t("bank.emptyRow"),
          }))}
        />
      </Field>
      <fieldset>
        <legend className="mb-[5px] text-[12px] font-medium">{t("bank.amountWay")}</legend>
        <div className="flex flex-wrap gap-2">
          {[false, true].map((one) => (
            <label
              key={String(one)}
              className={cn(
                "flex min-h-10 cursor-pointer items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[13px] max-[1023.98px]:min-h-11",
                oneColumn === one && "border-[var(--accent)] bg-[var(--accent-subtle)] font-medium",
              )}
            >
              <input type="radio" name="layout-way" checked={oneColumn === one} onChange={() => pickWay(one)} />
              {t(one ? "bank.oneColumn" : "bank.twoColumns")}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {pick("date", true)}
        {pick("time")}
        {pick("balance")}
        {oneColumn ? [pick("amount", true), pick("side")] : [pick("money_in"), pick("money_out")]}
      </div>
      <fieldset>
        <legend className="mb-[5px] text-[12px] font-medium">{t("bank.col_description")}</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {options.map((option, i) => (
            <label key={option.value} className="flex min-h-8 cursor-pointer items-center gap-2 text-[13px]">
              <input
                type="checkbox"
                className="h-4 w-4"
                checked={draft.description.includes(i)}
                onChange={() =>
                  onChange({
                    ...draft,
                    description: draft.description.includes(i) ? draft.description.filter((c) => c !== i) : [...draft.description, i].sort((a, b) => a - b),
                  })
                }
              />
              <span className="mono text-[12px] text-[var(--muted)]">{option.code}</span>
              {option.label}
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
