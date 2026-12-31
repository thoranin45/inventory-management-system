"use client";

import * as React from "react";
import Link from "next/link";
import { Copy, Undo2 } from "lucide-react";

import { DocLink, useShowSaved } from "@/components/document-page/doc-trail";
import { FinanceDocument, SheetPage, useAdminId, useGoTo } from "@/components/document-page/finance-page";
import { StepButtons, type MenuEntry } from "@/components/document-page/frame";
import { Sections } from "@/components/document-page/parts";
import { AttachmentsSection } from "@/components/documents/attachments";
import { Dialog } from "@/components/ui/dialog";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { StatusBadge } from "@/components/ui/status-badge";
import type { JournalEntryDetail } from "@/lib/api/schemas/gl";
import type { TrailStop } from "@/lib/doc-trail";
import { formatDocDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useJournalEntry } from "@/lib/query/gl";
import { EntryAccounts } from "./entry-accounts";
import { entryText, sourceHref, sourceLabel, sourceStop } from "./ledger-copy";
import { ManualEntryDrawer } from "./manual-entry-drawer";
import type { T } from "./parts";
import { ReverseDialog } from "./reverse-dialog";

/** `/journal/{id}`: a journal entry on one page. It is posted in one go, so it has no steps. */
export function EntryPage({ id }: { id: number }) {
  return (
    <FinanceDocument kind="JOURNAL_ENTRY" id={id} query={useJournalEntry(useAdminId(id))}>
      {(entry) => <Loaded entry={entry} />}
    </FinanceDocument>
  );
}

/** What is to be known about it: it can't be changed, and where it is put right instead. */
function standing(t: T, entry: JournalEntryDetail): string {
  if (entry.reversed_by_entry_number) return t("docPage.entryReversed", { number: entry.reversed_by_entry_number });
  if (entry.reverses_entry_number) return t("docPage.entryReverses", { number: entry.reverses_entry_number });
  if (entry.source_type === "OPENING_BALANCE") return t("docPage.entryOpening");
  if (entry.source_id === null) return t("entry.finalNote");
  return t("docPage.entryFromDocument", { source: sourceLabel(t, entry.source_type) });
}

function Loaded({ entry }: { entry: JournalEntryDetail }) {
  const { t, locale } = useI18n();
  const stop: TrailStop = { kind: "JOURNAL_ENTRY", id: entry.id, number: entry.entry_number };
  const goTo = useGoTo();
  const showSaved = useShowSaved(stop);
  const [reversing, setReversing] = React.useState(false);
  const [copying, setCopying] = React.useState(false);

  const reversal = entry.reverses_entry_number !== null;
  const reversed = entry.reversed_by_entry_number !== null;
  const opening = entry.source_type === "OPENING_BALANCE" && !reversal && !reversed;
  const menu: MenuEntry[] =
    entry.source_type === "MANUAL" && !reversal
      ? [
          { label: t("entry.copy"), icon: Copy, onSelect: () => setCopying(true) },
          ...(reversed ? [] : [{ label: t("entry.reverse"), icon: Undo2, onSelect: () => setReversing(true) }]),
        ]
      : [];
  return (
    <>
      <SheetPage
        stop={stop}
        status="POSTED"
        badge={reversal || reversed ? <StatusBadge tone="neutral" label={t(reversal ? "posting.reversal" : "posting.reversed")} /> : null}
        party={entryText(t, entry)}
        total={{ label: t("posting.total"), value: <MoneyDisplay value={entry.total} /> }}
        next={standing(t, entry)}
        buttons={
          opening ? <StepButtons next={{ main: "opening" }} actions={{ opening: { label: t("docPage.goToOpening"), href: "/accounting-setup?tab=opening" } }} /> : null
        }
        menu={menu}
        facts={[
          { label: t("posting.colDate"), value: formatDocDate(entry.entry_date, locale) },
          { label: t("posting.colSource"), value: sourceLabel(t, entry.source_type) },
          { label: t("posting.colDocument"), value: entry.document_number === null ? null : <Source entry={entry} number={entry.document_number} /> },
        ]}
      >
        <EntryAccounts entry={entry} />
        <Sections>
          {/* an entry of a document has its files on that document */}
          {entry.source_id === null ? <AttachmentsSection type="JOURNAL_ENTRY" id={entry.id} status="POSTED" card /> : null}
        </Sections>
      </SheetPage>
      <Dialog open={reversing} onOpenChange={setReversing}>
        {reversing ? (
          <ReverseDialog
            entry={entry}
            onClose={() => setReversing(false)}
            onReversed={(id) => {
              setReversing(false);
              goTo("JOURNAL_ENTRY", id);
            }}
          />
        ) : null}
      </Dialog>
      <ManualEntryDrawer
        open={copying}
        copy={copying ? entry : null}
        onClose={() => setCopying(false)}
        onPosted={(posted) => {
          setCopying(false);
          showSaved("JOURNAL_ENTRY", posted.id);
        }}
      />
    </>
  );
}

/** The document it was posted from. */
function Source({ entry, number }: { entry: JournalEntryDetail; number: string }) {
  const page = sourceStop(entry.source_type, entry.source_id);
  const list = sourceHref(entry.source_type, entry.source_id, number);
  const look = "mono text-[var(--accent)] underline-offset-2 hover:underline";
  if (page) {
    return (
      <DocLink stop={page} className={look}>
        {number}
      </DocLink>
    );
  }
  return list ? (
    <Link href={list} className={look}>
      {number}
    </Link>
  ) : (
    <span className="mono">{number}</span>
  );
}
