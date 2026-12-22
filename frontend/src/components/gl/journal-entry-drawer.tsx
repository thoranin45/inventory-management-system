"use client";

import * as React from "react";
import Link from "next/link";

import { Row, Section } from "@/components/invoices/doc-parts";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { ErrorState, LoadingState } from "@/components/ui/states";
import type { JournalEntryDetail } from "@/lib/api/schemas/gl";
import { formatDocDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useJournalEntry } from "@/lib/query/gl";
import { entryText, sourceHref, sourceLabel } from "./ledger-copy";
import { accountName } from "./parts";

const CELL = "px-3 py-2 align-top";

function Lines({ entry }: { entry: JournalEntryDetail }) {
  const { t, locale } = useI18n();
  const amount = (value: string) => (Number(value) === 0 ? null : <MoneyDisplay value={value} symbol="" />);
  return (
    <section>
      <h3 className="wc-section-label mb-2">{t("posting.lines")}</h3>
      <div className="overflow-x-auto rounded-[var(--r-md)] border border-[var(--border)]">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="border-b border-[var(--border)] text-left text-[11.5px] text-[var(--muted)]">
              <th className={`${CELL} font-medium`}>{t("gl.colAccount")}</th>
              <th className={`${CELL} text-right font-medium`}>{t("posting.debit")}</th>
              <th className={`${CELL} text-right font-medium`}>{t("posting.credit")}</th>
            </tr>
          </thead>
          <tbody>
            {entry.lines.map((line) => (
              <tr key={line.line_no} className="border-b border-[var(--border)]">
                <td className={CELL}>
                  <span className="mono mr-2 text-[12.5px] text-[var(--muted)]">{line.account_code}</span>
                  {accountName({ name_th: line.account_name_th, name_en: line.account_name_en }, locale)}
                  {line.description ? <span className="block text-[12px] text-[var(--muted)]">{line.description}</span> : null}
                </td>
                <td className={`${CELL} text-right`}>{amount(line.debit)}</td>
                <td className={`${CELL} text-right`}>{amount(line.credit)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="font-semibold">
              <th scope="row" className={`${CELL} text-left`}>
                {t("posting.total")}
              </th>
              <td className={`${CELL} text-right`}>{amount(entry.total)}</td>
              <td className={`${CELL} text-right`}>{amount(entry.total)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

function Body({ id }: { id: number }) {
  const { t, locale } = useI18n();
  const { data: entry, isLoading, error, refetch } = useJournalEntry(id);
  if (isLoading) return <LoadingState />;
  if (!entry) return <ErrorState error={error} onRetry={() => void refetch()} />;
  const href = sourceHref(entry.source_type, entry.source_id, entry.document_number);
  return (
    <>
      <div className="mono text-[17px] font-semibold">{entry.entry_number}</div>
      <Section title={t("sales.summary")}>
        <Row label={t("posting.colDate")}>{formatDocDate(entry.entry_date, locale)}</Row>
        <Row label={sourceLabel(t, entry.source_type)}>
          {href ? (
            <Link href={href} className="mono underline">
              {entry.document_number}
            </Link>
          ) : (
            <span className="mono">{entry.document_number ?? "—"}</span>
          )}
        </Row>
        <Row label={t("posting.colDescription")}>{entryText(t, entry)}</Row>
        {entry.reversed_by_entry_number ? (
          <Row label={t("posting.colStatus")}>{t("posting.reversedBy", { n: entry.reversed_by_entry_number })}</Row>
        ) : null}
      </Section>
      <Lines entry={entry} />
    </>
  );
}

export function JournalEntryDrawer({ id, onClose }: { id: number | null; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Drawer open={id !== null} onOpenChange={(open) => (open ? null : onClose())}>
      <DrawerContent title={t("posting.entryTitle")}>{id !== null ? <Body key={id} id={id} /> : null}</DrawerContent>
    </Drawer>
  );
}
