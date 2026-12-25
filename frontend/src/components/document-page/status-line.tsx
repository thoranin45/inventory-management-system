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

/** The steps of the document on one line, with who and when under each. */
export function StatusLine({ steps, status, history, label }: { steps: readonly Step[]; status: string; history: readonly HistoryEvent[]; label: string }) {
  const { t, locale } = useI18n();
  const statusLabel = useStatusLabel();
  const stopped = STOPPED.includes(status);
  const end = stopped ? history.find((e) => e.document === null && e.to_status === status) : undefined;
  const line = (e: { username: string; at: string }) => `${e.username} · ${formatBusinessDateTime(e.at, locale)}`;
  return (
    <div className="@container px-5 pb-4 pt-[18px]">
      <ol aria-label={label} className="grid grid-cols-1 gap-x-3 gap-y-3 @min-[560px]:auto-cols-fr @min-[560px]:grid-flow-col">
        {stepStates(steps, status, history).map(({ step, state, by, skipped }) => {
          const current = state === "current";
          return (
            <li key={step.key} aria-current={current ? "step" : undefined} className="flex min-w-0 gap-3 @min-[560px]:flex-col @min-[560px]:gap-2">
              <span
                aria-hidden
                className={cn(
                  "w-[5px] flex-none rounded-[var(--r-full)] transition-colors duration-300 @min-[560px]:h-[5px] @min-[560px]:w-full",
                  stopped || state === "ahead" ? "bg-[var(--border)]" : current ? "bg-[var(--accent)]" : "bg-[var(--success)]",
                )}
              />
              <div className="min-w-0 text-[13px]">
                <div
                  className={cn(
                    "flex items-center gap-1",
                    current ? "font-semibold text-[var(--accent)]" : state === "ahead" || stopped ? "text-[var(--muted)]" : "font-medium",
                  )}
                >
                  {state === "done" && !stopped ? <Check aria-hidden strokeWidth={2.5} className="h-4 w-4 flex-none text-[var(--success)]" /> : null}
                  {/* one step may stand for several statuses: say which one it is at */}
                  {t(step.label)}
                  {current && step.statuses.length > 1 ? <span className="font-normal text-[var(--muted)]">· {statusLabel(status)}</span> : null}
                </div>
                <div className="tnum text-[12px] text-[var(--muted)]">
                  {skipped ? t("docPage.skipped") : by ? line(by) : null}
                  {state === "done" && !stopped ? <span className="sr-only"> {t("orders.stateDone")}</span> : null}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      {stopped ? (
        <p className="mt-3 flex flex-wrap items-center gap-x-2 text-[13px] text-[var(--danger)]">
          <Ban aria-hidden className="h-4 w-4 flex-none" />
          <span className="font-semibold">{status === "REJECTED" ? t("docPage.quoteRejected") : statusLabel(status)}</span>
          {end ? <span className="tnum">{line(end)}</span> : null}
        </p>
      ) : null}
    </div>
  );
}
