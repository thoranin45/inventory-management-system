"use client";

import * as React from "react";
import { StickyNote } from "lucide-react";
import { toast } from "sonner";

import { useStatusLabel } from "@/components/orders/status-label";
import { Button } from "@/components/ui/button";
import { InitialsAvatar } from "@/components/ui/initials-avatar";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { NOTE_MAX, type HistoryEvent, type PageKind } from "@/lib/api/schemas/document-trail";
import { auditActionText } from "@/lib/audit-copy";
import { historyDetail } from "@/lib/document-history";
import { plainNumber } from "@/lib/api/schemas/units";
import { isApiError } from "@/lib/api/errors";
import { formatBusinessDateTime } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { useAddNote, useDocumentTrail } from "@/lib/query/document-trail";
import { cn } from "@/lib/utils";
import { DocLink } from "./doc-trail";
import { linkedNumber } from "./kinds";

/** Shown before "older"; the rest is one press away. */
const NEWEST = 4;

/** Who did what, newest first, with a box to write a note for the team. */
export function DocumentHistory({ kind, id }: { kind: PageKind; id: number }) {
  const t = useT();
  const trail = useDocumentTrail(kind, id);
  const [all, setAll] = React.useState(false);
  const events = trail.data?.history ?? [];
  const older = events.length - NEWEST;
  return (
    <aside
      aria-label={t("docPage.history")}
      className="flex flex-col gap-4 rounded-[var(--r-lg)] border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <h2 className="text-[15px] font-semibold">{t("docPage.history")}</h2>
      <NoteBox kind={kind} id={id} />
      {trail.isLoading ? <LoadingState label={t("docPage.historyLoading")} /> : null}
      {trail.isError ? <ErrorState error={trail.error} onRetry={() => void trail.refetch()} compact /> : null}
      <ul className="flex flex-col gap-4">
        {(all ? events : events.slice(0, NEWEST)).map((event) => (
          <Entry key={event.id} event={event} of={kind} />
        ))}
      </ul>
      {older > 0 ? (
        <Button variant="ghost" className="self-start text-[var(--accent)]" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t("docPage.fewer") : t("docPage.older", { n: older })}
        </Button>
      ) : null}
    </aside>
  );
}

function Entry({ event, of }: { event: HistoryEvent; of: PageKind }) {
  const { t, locale } = useI18n();
  const statusLabel = useStatusLabel();
  const status = (code: string) => (of === "QUOTATION" && code === "REJECTED" ? t("docPage.quoteRejected") : statusLabel(code));
  const detail = historyDetail(event, locale);
  const note = event.action === "ADD_NOTE";
  return (
    <li className="wc-view-in flex gap-3">
      <InitialsAvatar name={event.username} className="h-8 w-8" />
      <div className="min-w-0 flex-1 text-[13px]">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="font-semibold">{event.username}</span>
          <span className="tnum text-[12px] text-[var(--muted)]">{formatBusinessDateTime(event.at, locale)}</span>
        </div>
        {event.to_status ? (
          <div>
            {event.from_status ? (
              <>
                <span className="text-[var(--muted)]">{status(event.from_status)}</span>{" "}
                <span aria-hidden className="text-[var(--muted)]">
                  →
                </span>
                <span className="sr-only">{t("qty.becomes")}</span>{" "}
              </>
            ) : null}
            <span className="font-semibold text-[var(--accent)]">{status(event.to_status)}</span>
          </div>
        ) : note ? null : (
          <div>
            {auditActionText(t, event.action)}
            {event.document ? (
              <>
                {" "}
                <DocLink stop={event.document} className="mono font-medium text-[var(--accent)] underline-offset-2 hover:underline">
                  {linkedNumber(t, event.document)}
                </DocLink>
              </>
            ) : null}
          </div>
        )}
        {note ? (
          <p className="mt-1 flex items-start gap-2 whitespace-pre-line rounded-[var(--r-md)] bg-[var(--warning-subtle)] px-3 py-2 [overflow-wrap:anywhere]">
            <StickyNote aria-hidden className="mt-[2px] h-4 w-4 flex-none text-[var(--warning)]" />
            <span className="sr-only">{t("docPage.note")}: </span>
            {detail}
          </p>
        ) : detail ? (
          <div className="text-[var(--muted)] [overflow-wrap:anywhere]">{detail}</div>
        ) : null}
        {event.goods.length > 0 ? (
          <ul className="text-[var(--muted)]">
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
      </div>
    </li>
  );
}

function NoteBox({ kind, id }: { kind: PageKind; id: number }) {
  const t = useT();
  const fieldId = React.useId();
  const add = useAddNote(kind, id);
  const [text, setText] = React.useState("");
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const note = text.trim();
    if (!note || add.isPending) return;
    add.mutate(note, {
      onSuccess: () => {
        setText("");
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
