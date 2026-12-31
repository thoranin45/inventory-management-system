"use client";

import { HEAD, LinesPart, TD, TH } from "@/components/document-page/goods-table";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import type { JournalEntryDetail } from "@/lib/api/schemas/gl";
import { isZero } from "@/lib/decimal";
import { useI18n } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { Words } from "./help";
import { accountName } from "./parts";

/** The accounts of an entry, and what debit and credit come to. */
export function EntryAccounts({ entry }: { entry: JournalEntryDetail }) {
  const { t, locale } = useI18n();
  const amount = (value: string) => (isZero(value) ? null : <MoneyDisplay value={value} symbol="" />);
  const reversal = entry.reverses_entry_number !== null || entry.reversed_by_entry_number !== null;
  return (
    <LinesPart title={t("posting.lines")} note={<Words terms={["debit", "credit", ...(reversal ? ["reversal" as const] : [])]} />}>
      <thead>
        <tr className={HEAD}>
          <th scope="col" className={cn(TH, "pl-6 text-left")}>
            {t("gl.colAccount")}
          </th>
          <th scope="col" className={TH}>
            {t("posting.debit")}
          </th>
          <th scope="col" className={cn(TH, "pr-6")}>
            {t("posting.credit")}
          </th>
        </tr>
      </thead>
      <tbody>
        {entry.lines.map((line) => {
          const about = [line.customer_name ?? line.supplier_name, line.description].filter(Boolean).join(" · ");
          return (
            <tr key={line.line_no} className="border-b border-[var(--border)]">
              <td className="py-3 pl-6 pr-2 align-top">
                <span className="mono mr-2 text-[var(--muted)]">{line.account_code}</span>
                <span className="font-medium">{accountName({ name_th: line.account_name_th, name_en: line.account_name_en }, locale)}</span>
                {about ? <span className="block text-[12px] text-[var(--muted)] [overflow-wrap:anywhere]">{about}</span> : null}
              </td>
              <td className={TD}>{amount(line.debit)}</td>
              <td className={cn(TD, "pr-6")}>{amount(line.credit)}</td>
            </tr>
          );
        })}
      </tbody>
      <tfoot>
        <tr className="border-b border-[var(--border)] font-semibold">
          <th scope="row" className="py-3 pl-6 pr-2 text-left font-semibold">
            {t("posting.total")}
          </th>
          <td className={TD}>{amount(entry.total)}</td>
          <td className={cn(TD, "pr-6")}>{amount(entry.total)}</td>
        </tr>
      </tfoot>
    </LinesPart>
  );
}
