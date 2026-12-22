"use client";

import * as React from "react";
import Link from "next/link";
import { Copy, Undo2 } from "lucide-react";
import { toast } from "sonner";

import { passwordFieldClass } from "@/components/account/change-password-form";
import { AttachmentsSection } from "@/components/documents/attachments";
import { Row, Section } from "@/components/invoices/doc-parts";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { ErrorState, LoadingState } from "@/components/ui/states";
import type { JournalEntryDetail } from "@/lib/api/schemas/gl";
import { businessToday } from "@/lib/business-date";
import { formatDocDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useJournalEntry, useReverseManualEntry } from "@/lib/query/gl";
import { Words } from "./help";
import { entryText, sourceHref, sourceLabel } from "./ledger-copy";
import { accountName, errorOf, Field, FormAlert, type FormError } from "./parts";

const CELL = "px-3 py-2 align-top";

export function EntryLinesTable({ entry }: { entry: JournalEntryDetail }) {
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
                  {line.customer_name || line.supplier_name || line.description ? (
                    <span className="block text-[12px] text-[var(--muted)]">
                      {[line.customer_name ?? line.supplier_name, line.description].filter(Boolean).join(" · ")}
                    </span>
                  ) : null}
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
      <Words className="mt-2" terms={["debit", "credit", ...(entry.reverses_entry_number || entry.reversed_by_entry_number ? ["reversal" as const] : [])]} />
    </section>
  );
}

/** Take back an entry made by hand with a second one. */
function ReverseDialog({ entry, onClose, onReversed }: { entry: JournalEntryDetail; onClose: () => void; onReversed: (id: number) => void }) {
  const { t } = useI18n();
  const reverse = useReverseManualEntry();
  const [date, setDate] = React.useState(() => (businessToday() < entry.entry_date ? entry.entry_date : businessToday()));
  const [reason, setReason] = React.useState("");
  const [checked, setChecked] = React.useState(false);
  const [formError, setFormError] = React.useState<FormError | null>(null);
  const dateError = checked && !date ? t("posting.errStartRequired") : "";
  const reasonError = checked && !reason.trim() ? t("entry.errReason") : "";

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setChecked(true);
    setFormError(null);
    if (!date || !reason.trim()) return;
    reverse.mutateAsync({ id: entry.id, entry_date: date, reason: reason.trim() }).then(
      (reversal) => {
        toast.success(t("entry.reversedToast", { n: entry.entry_number, by: reversal.entry_number }));
        onReversed(reversal.id);
      },
      (error) => setFormError(errorOf(t, error)),
    );
  };
  return (
    <DialogContent title={t("entry.reverseTitle", { n: entry.entry_number })} description={t("entry.reverseLede")}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field id="reverse-date" label={t("posting.colDate")} error={dateError}>
          <DateInput
            id="reverse-date"
            value={date}
            onChange={setDate}
            min={entry.entry_date}
            invalid={!!dateError}
            describedBy={dateError ? "reverse-date-note" : undefined}
          />
        </Field>
        <Field id="reverse-reason" label={t("entry.reason")} error={reasonError}>
          <input
            id="reverse-reason"
            autoComplete="off"
            maxLength={300}
            aria-invalid={!!reasonError}
            aria-describedby={reasonError ? "reverse-reason-note" : undefined}
            className={passwordFieldClass}
            value={reason}
            onChange={(e) => setReason(e.currentTarget.value)}
          />
        </Field>
        <FormAlert error={formError} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("gl.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={reverse.isPending}>
            {reverse.isPending ? t("gl.saving") : t("entry.reverse")}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}

type Actions = {
  onOpen: (id: number) => void;
  /** leave out where there is no form to copy into */
  onCopy?: (entry: JournalEntryDetail) => void;
};

function Body({ id, onOpen, onCopy }: { id: number } & Actions) {
  const { t, locale } = useI18n();
  const { data: entry, isLoading, error, refetch } = useJournalEntry(id);
  const [reversing, setReversing] = React.useState(false);
  if (isLoading) return <LoadingState />;
  if (!entry) return <ErrorState error={error} onRetry={() => void refetch()} />;
  const href = sourceHref(entry.source_type, entry.source_id, entry.document_number);
  const byHand = entry.source_type === "MANUAL" && entry.reverses_entry_number === null;
  return (
    <>
      <div className="mono text-[17px] font-semibold">{entry.entry_number}</div>
      <Section title={t("sales.summary")}>
        <Row label={t("posting.colDate")}>{formatDocDate(entry.entry_date, locale)}</Row>
        {entry.source_id === null ? (
          <Row label={t("posting.colSource")}>{sourceLabel(t, entry.source_type)}</Row>
        ) : (
          <Row label={sourceLabel(t, entry.source_type)}>
            {href ? (
              <Link href={href} className="mono underline">
                {entry.document_number}
              </Link>
            ) : (
              <span className="mono">{entry.document_number ?? "—"}</span>
            )}
          </Row>
        )}
        <Row label={t("posting.colDescription")}>{entryText(t, entry)}</Row>
        {entry.reversed_by_entry_number ? (
          <Row label={t("posting.colStatus")}>{t("posting.reversedBy", { n: entry.reversed_by_entry_number })}</Row>
        ) : null}
      </Section>
      <EntryLinesTable entry={entry} />
      {/* an entry of a document has its files on that document */}
      {entry.source_id === null ? <AttachmentsSection type="JOURNAL_ENTRY" id={entry.id} status="POSTED" /> : null}
      {byHand ? (
        <div className="flex flex-wrap justify-end gap-2">
          {onCopy ? (
            <Button variant="secondary" onClick={() => onCopy(entry)}>
              <Copy aria-hidden className="h-4 w-4" />
              {t("entry.copy")}
            </Button>
          ) : null}
          {entry.reversed_by_entry_number ? null : (
            <Button variant="secondary" onClick={() => setReversing(true)}>
              <Undo2 aria-hidden className="h-4 w-4" />
              {t("entry.reverse")}
            </Button>
          )}
        </div>
      ) : null}
      <Dialog open={reversing} onOpenChange={setReversing}>
        {reversing ? <ReverseDialog entry={entry} onClose={() => setReversing(false)} onReversed={onOpen} /> : null}
      </Dialog>
    </>
  );
}

export function JournalEntryDrawer({ id, onClose, ...actions }: { id: number | null; onClose: () => void } & Actions) {
  const { t } = useI18n();
  return (
    <Drawer open={id !== null} onOpenChange={(open) => (open ? null : onClose())}>
      <DrawerContent title={t("posting.entryTitle")}>{id !== null ? <Body key={id} id={id} {...actions} /> : null}</DrawerContent>
    </Drawer>
  );
}
