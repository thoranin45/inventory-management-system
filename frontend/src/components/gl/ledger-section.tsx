"use client";

import Link from "next/link";

import * as onPage from "@/components/document-page/parts";
import * as inPanel from "@/components/invoices/doc-parts";
import { FoldSection } from "@/components/ui/fold";
import type { SourceType } from "@/lib/api/schemas/gl";
import { useI18n } from "@/lib/i18n/client";
import { useDocumentPostings } from "@/lib/query/gl";
import { problemText } from "./ledger-copy";

/**
 * GL1: a document's journal entries. Shows nothing while
 * automatic posting is off (and never blocks the document: no loading or
 * error state).
 */
export function LedgerSection({
  type,
  id,
  status,
  card = false,
}: {
  type: SourceType;
  id: number;
  status: string;
  /** at the foot of a document's page: one line until it is pressed, open by itself when something is wrong */
  card?: boolean;
}) {
  const { t, locale } = useI18n();
  const { data } = useDocumentPostings(type, id, status);
  if (!data || data.state === "OFF" || data.state === "NOT_DUE") return null;

  const { Section } = inPanel;
  const { Row } = card ? onPage : inPanel;
  const entry = (entryId: number, number: string | null) => (
    <Link href={`/journal?open=${entryId}`} className="mono underline">
      {number}
    </Link>
  );
  const body = (
    <>
      {data.state === "NOT_RECORDED" ? <p className="py-2 text-[13px]">{t("posting.docNotRecorded")}</p> : null}
      {data.state === "BEFORE_START" ? (
        <p className="py-2 text-[13px] text-[var(--muted)]">{t("posting.docBeforeStart")}</p>
      ) : null}
      {data.postings.map((p) => (
        <div key={p.id}>
          {p.journal_entry_id !== null ? (
            // the only entry of a document from before the start date is the one that takes it back
            <Row label={t(p.source_type === type ? "posting.docEntry" : "posting.docReversal")}>
              {entry(p.journal_entry_id, p.entry_number)}
            </Row>
          ) : null}
          {p.reversal_entry_id !== null ? (
            <Row label={t("posting.docReversal")}>{entry(p.reversal_entry_id, p.reversal_entry_number)}</Row>
          ) : null}
          {p.status === "CANCELLED" ? (
            <p className="py-2 text-[13px] text-[var(--muted)]">{t("posting.docCancelled")}</p>
          ) : null}
          {p.problem ? (
            <p className="py-2 text-[13px] text-[var(--warning)]">
              {p.status === "REVERSE_WAITING" ? `${t("posting.reverseWaiting")}: ` : null}
              {problemText(t, p, locale)}
            </p>
          ) : null}
        </div>
      ))}
    </>
  );
  if (!card) return <Section title={t("posting.docTitle")}>{body}</Section>;
  const numbers = data.postings.flatMap((p) => [p.entry_number, p.reversal_entry_number]).filter(Boolean).join(", ");
  return (
    <FoldSection label={t("posting.docTitle")} value={numbers} forced={numbers === "" || data.postings.some((p) => p.problem !== null)}>
      {body}
    </FoldSection>
  );
}
