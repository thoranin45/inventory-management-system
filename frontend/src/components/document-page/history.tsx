"use client";

import * as React from "react";
import { PenLine, StickyNote } from "lucide-react";
import { toast } from "sonner";

import { useStatusLabel } from "@/components/orders/status-label";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/fold";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { NOTE_MAX, type HistoryEvent, type PageKind } from "@/lib/api/schemas/document-trail";
import { auditActionText } from "@/lib/audit-copy";
import { historyDetail } from "@/lib/document-history";
import { plainNumber } from "@/lib/api/schemas/units";
import { isApiError } from "@/lib/api/errors";
import { businessDayAndTime, formatBusinessDateTime, formatDocDate, formatShortDateTime, type DateLocale } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { useAddNote, useDocumentTrail } from "@/lib/query/document-trail";
import { cn } from "@/lib/utils";
import { DocLink } from "./doc-trail";
import { linkedNumber } from "./kinds";

/** The day a document was made, for one that keeps no date of its own. */
export function madeOn(history: readonly HistoryEvent[], locale: DateLocale): string | null {
  const first = history.findLast((e) => e.document === null);
  return first ? formatDocDate(businessDayAndTime(first.at)?.day, locale) : null;
}

/** Shown before "older"; the rest is one press away. */
const NEWEST = 4;

/** Who did what, newest first; a note for the team is one press away. */
export function DocumentHistory({ kind, id }: { kind: PageKind; id: number }) {
  const t = useT();
  const trail = useDocumentTrail(kind, id);
  const [all, setAll] = React.useState(false);
  const [writing, setWriting] = React.useState(false);
  const boxId = React.useId();
  const events = trail.data?.history ?? [];
  const older = events.length - NEWEST;
  return (
    <section aria-label={t("docPage.history")} className="rounded-[var(--r-lg)] border border-[var(--border)] bg-[var(--surface)] px-4 pb-4 pt-2">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-3">
        <h2 className="text-[14px] font-semibold">{t("docPage.history")}</h2>
        <Button size="sm" variant="ghost" className="-mr-2" aria-expanded={writing} aria-controls={boxId} onClick={() => setWriting(!writing)}>
          <PenLine aria-hidden className="h-4 w-4" />
          {t("docPage.noteWrite")}
        </Button>
      </div>
      <Fold open={writing} id={boxId}>
        <div className="pb-4 pt-1">
          <NoteBox kind={kind} id={id} open={writing} onSaved={() => setWriting(false)} />
        </div>
      </Fold>
      {trail.isLoading ? <LoadingState label={t("docPage.historyLoading")} /> : null}
      {trail.isError ? <ErrorState error={trail.error} onRetry={() => void trail.refetch()} compact /> : null}
      <ul className="mt-1">
        {(all ? events : events.slice(0, NEWEST)).map((event) => (
          <Entry key={event.id} event={event} of={kind} />
        ))}
      </ul>
      {older > 0 ? (
        <Button size="sm" variant="ghost" className="-ml-2 mt-1 text-[var(--accent)]" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t("docPage.fewer") : t("docPage.older", { n: older })}
        </Button>
      ) : null}
    </section>
  );
}

/** What happened, then who and when. The dots are joined by a line, down to the last one shown. */
function Entry({ event, of }: { event: HistoryEvent; of: PageKind }) {
  const { t, locale } = useI18n();
  const statusLabel = useStatusLabel();
  const status = (code: string) => (of === "QUOTATION" && code === "REJECTED" ? t("docPage.quoteRejected") : statusLabel(code));
  const detail = historyDetail(event, locale);
  const note = event.action === "ADD_NOTE";
  return (
    <li className="wc-view-in group relative pb-4 pl-5 text-[13px] last:pb-0">
      <span aria-hidden className="absolute bottom-[-8px] left-[4px] top-[8px] w-px bg-[var(--border)] group-last:hidden" />
      <span aria-hidden className={cn("absolute left-0 top-[6px] h-[9px] w-[9px] rounded-full border-2 border-[var(--surface)]", event.to_status ? "bg-[var(--accent)]" : note ? "bg-[var(--warning)]" : "bg-[var(--border-strong)]")} />
      {note ? (
        <p className="flex items-start gap-2 whitespace-pre-line rounded-[var(--r-md)] bg-[var(--warning-subtle)] px-3 py-2 [overflow-wrap:anywhere]">
          <StickyNote aria-hidden className="mt-[2px] h-4 w-4 flex-none text-[var(--warning)]" />
          <span className="sr-only">{t("docPage.note")}: </span>
          {detail}
        </p>
      ) : (
        <div className="font-medium">
          {event.to_status ? status(event.to_status) : auditActionText(t, event.action)}
          {event.document && !event.to_status ? (
            <>
              {" "}
              <DocLink stop={event.document} className="mono whitespace-nowrap text-[var(--accent)] underline-offset-2 hover:underline">
                {linkedNumber(t, event.document)}
              </DocLink>
            </>
          ) : null}
        </div>
      )}
      {detail && !note ? <div className="text-[12px] text-[var(--muted)] [overflow-wrap:anywhere]">{detail}</div> : null}
      {event.goods.length > 0 ? (
        <ul className="text-[12px] text-[var(--muted)]">
          {event.goods.map((g, i) => (
            <li key={i} className="flex items-baseline justify-between gap-3">
              <span className="min-w-0">{g.product_name}</span>
              <span className="tnum flex-none">
                {plainNumber(g.quantity)} {g.unit_name ?? ""}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="tnum text-[12px] text-[var(--muted)]" title={formatBusinessDateTime(event.at, locale)}>
        {event.username} · {formatShortDateTime(event.at, locale)}
      </div>
    </li>
  );
}

function NoteBox({ kind, id, open, onSaved }: { kind: PageKind; id: number; open: boolean; onSaved: () => void }) {
  const t = useT();
  const fieldId = React.useId();
  const add = useAddNote(kind, id);
  const [text, setText] = React.useState("");
  const box = React.useRef<HTMLTextAreaElement>(null);
  React.useEffect(() => {
    if (open) box.current?.focus({ preventScroll: true });
  }, [open]);
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const note = text.trim();
    if (!note || add.isPending) return;
    add.mutate(note, {
      onSuccess: () => {
        setText("");
        onSaved();
        toast.success(t("docPage.noteSaved"));
      },
      onError: (error) => toast.error(t("docPage.noteFailed"), { description: isApiError(error) ? error.userMessage : t("common.somethingWrong") }),
    });
  };
  return (
    <form onSubmit={save} className="flex flex-col gap-1">
      <label htmlFor={fieldId} className="text-[12px] text-[var(--muted)]">
        {t("docPage.noteLabel")}
      </label>
      <div className="flex items-end gap-2">
        <textarea
          ref={box}
          id={fieldId}
          rows={1}
          maxLength={NOTE_MAX}
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
          className={cn(
            "min-h-11 min-w-0 flex-1 resize-none rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-[10px] text-[16px] outline-hidden [field-sizing:content]",
            "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)] min-[768px]:text-[13px]",
          )}
        />
        <Button type="submit" className="h-11" disabled={!text.trim() || add.isPending}>
          {t("docPage.noteSave")}
        </Button>
      </div>
    </form>
  );
}
