"use client";

import * as React from "react";
import { Ban, Check } from "lucide-react";

import { useStatusLabel } from "@/components/orders/status-label";
import type { HistoryEvent } from "@/lib/api/schemas/document-trail";
import { formatBusinessDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { cn } from "@/lib/utils";

/** One step of the line. It may stand for several statuses of the document. */
export interface Step {
  key: string;
  statuses: readonly string[];
  label: MessageKey;
}

export interface StepState {
  step: Step;
  state: "done" | "current" | "ahead";
  /** who brought the document here, and when */
  by: { username: string; at: string } | null;
  /** the document went past this step without stopping at it */
  skipped: boolean;
}

/** It ended before the last step: called off, or turned down by the customer. */
const STOPPED = ["CANCELLED", "VOID", "REJECTED"];

/** Where the document stands on the line. One that was stopped keeps the steps it had reached. */
export function stepStates(steps: readonly Step[], status: string, history: readonly HistoryEvent[]): StepState[] {
  const moves = history.filter((e) => e.document === null && e.to_status !== null);
  const first = history.at(-1);
  const reached = (code: string) => steps.findIndex((s) => s.statuses.includes(code));
  const stopped = STOPPED.includes(status);
  const now = stopped ? Math.max(0, ...moves.map((e) => reached(e.to_status!))) : reached(status);
  return steps.map((step, i) => {
    // newest first: the last time it came to this step
    const move = moves.find((e) => step.statuses.includes(e.to_status!)) ?? (i === 0 && first?.document === null ? first : undefined);
    const last = i === steps.length - 1;
    const state = i < now || (i === now && (last || stopped)) ? "done" : i === now ? "current" : "ahead";
    return {
      step,
      state,
      by: move && i <= now ? { username: move.username, at: move.at } : null,
      skipped: i < now && (move?.action === "SKIP_PICK_AND_PACK" || (!move && i > 0 && moves.length > 0)),
    };
  });
}

/**
 * The steps of the document on one line. Who came to a step and when is in the
 * history beside it, so here it is only a hint. In a narrow place the line says
 * where the document is, and the other names are left to a screen reader. One that
 * was stopped has no steps left to show: it says who stopped it, and when.
 */
export function StatusLine({ steps, status, history, label }: { steps: readonly Step[]; status: string; history: readonly HistoryEvent[]; label: string }) {
  const { t, locale } = useI18n();
  const statusLabel = useStatusLabel();
  const stopped = STOPPED.includes(status);
  const end = stopped ? history.find((e) => e.document === null && e.to_status === status) : undefined;
  const line = (e: { username: string; at: string }) => `${e.username} · ${formatBusinessDateTime(e.at, locale)}`;
  if (stopped) {
    return (
      <p className="flex flex-wrap items-center gap-x-2 px-6 pb-1 pt-4 text-[13px] text-[var(--danger)]">
        <Ban aria-hidden className="h-4 w-4 flex-none" />
        <span className="font-semibold">{status === "REJECTED" ? t("docPage.quoteRejected") : statusLabel(status)}</span>
        {end ? <span className="tnum">{line(end)}</span> : null}
      </p>
    );
  }
  const states = stepStates(steps, status, history);
  // the step it is at, or the last one when it is through
  const at = Math.max(0, states.findLastIndex((s) => s.state !== "ahead"));
  /** one step may stand for several statuses: say which one it is at */
  const name = ({ step, state }: StepState) => (
    <>
      {t(step.label)}
      {state === "current" && step.statuses.length > 1 ? <span className="font-normal text-[var(--muted)]"> · {statusLabel(status)}</span> : null}
    </>
  );
  return (
    <div className="@container px-6 pb-3 pt-4">
      <ol aria-label={label} className="flex items-center gap-1 @min-[620px]:gap-3">
        {states.map((s, i) => {
          const { step, state, by, skipped } = s;
          const current = state === "current";
          const done = state === "done";
          const how = skipped ? t("docPage.skipped") : by ? line(by) : null;
          return (
            <li
              key={step.key}
              aria-current={current ? "step" : undefined}
              title={how ?? undefined}
              className={cn("flex min-w-0 flex-1 items-center gap-2 text-[13px]", i === states.length - 1 && "@min-[620px]:flex-none")}
            >
              <span
                aria-hidden
                className={cn(
                  "h-[5px] w-full rounded-[var(--r-full)] transition-colors duration-300",
                  "@min-[620px]:grid @min-[620px]:h-5 @min-[620px]:w-5 @min-[620px]:flex-none @min-[620px]:place-items-center",
                  current ? "bg-[var(--accent)]" : done ? "bg-[var(--success)]" : "bg-[var(--border)] @min-[620px]:border-2 @min-[620px]:border-[var(--border-strong)] @min-[620px]:bg-transparent",
                )}
              >
                {done ? <Check strokeWidth={3} className="hidden h-3 w-3 text-[var(--surface)] @min-[620px]:block" /> : null}
                {current ? <span className="hidden h-2 w-2 rounded-full bg-[var(--surface)] @min-[620px]:block" /> : null}
              </span>
              <span
                className={cn(
                  "sr-only whitespace-nowrap @min-[620px]:not-sr-only",
                  current ? "font-semibold text-[var(--accent)]" : done ? "" : "text-[var(--muted)]",
                )}
              >
                {name(s)}
                {done ? <span className="sr-only"> {t("orders.stateDone")}</span> : null}
                {how ? <span className="sr-only"> {how}</span> : null}
              </span>
              {i < states.length - 1 ? <span aria-hidden className={cn("hidden h-px min-w-3 flex-1 @min-[620px]:block", done ? "bg-[var(--success)]" : "bg-[var(--border-strong)]")} /> : null}
            </li>
          );
        })}
      </ol>
      <p aria-hidden className="mt-2 flex items-baseline justify-between gap-3 text-[13px] @min-[620px]:hidden">
        <span className={cn("font-semibold", states[at].state === "current" ? "text-[var(--accent)]" : "text-[var(--success)]")}>{name(states[at])}</span>
        <span className="tnum text-[12px] text-[var(--muted)]">{t("docPage.stepOf", { n: at + 1, total: states.length })}</span>
      </p>
    </div>
  );
}
