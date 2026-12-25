"use client";

import * as React from "react";
import Link from "next/link";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ChevronDown, ChevronLeft, ChevronRight, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { isApiError } from "@/lib/api/errors";
import type { HistoryEvent, PageKind } from "@/lib/api/schemas/document-trail";
import { listPath, type TrailStop } from "@/lib/doc-trail";
import { useT } from "@/lib/i18n/client";
import { useDocumentTrail } from "@/lib/query/document-trail";
import { resolveRoute } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { DocLink, DocTrail, useNeighbours } from "./doc-trail";
import { StatusLine, type Step } from "./status-line";

/**
 * The page of one document (Owner 2026-12-24 for the orders, 2026-12-25 for the
 * rest): the way here, the number and the amount; the documents it belongs with;
 * its steps with the one thing to do next; the lines; and at the right who did what.
 */
export function DocumentPage({
  stop,
  covered,
  kindLabel,
  badge,
  party,
  total,
  actions,
  linked,
  banner,
  status,
  history,
  children,
}: {
  stop: TrailStop;
  /** a panel is open over the page */
  covered?: boolean;
  kindLabel: string;
  badge: React.ReactNode;
  party: React.ReactNode;
  total: { label: string; value: React.ReactNode };
  /** beside the previous and next buttons */
  actions?: React.ReactNode;
  linked: React.ReactNode;
  banner?: React.ReactNode;
  /** the steps, and what to do next */
  status: React.ReactNode;
  history: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="@container flex flex-col gap-4">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <DocTrail stop={stop} covered={covered} />
        <Neighbours stop={stop} />
      </div>
      <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="mono text-[24px] font-semibold tracking-[-0.01em]">{stop.number}</h1>
            {badge}
          </div>
          <p className="text-[13px] text-[var(--muted)]">
            {kindLabel} · {party}
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3 max-[559.98px]:w-full">
          {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
          <div className="ml-auto text-right">
            <div className="text-[12px] text-[var(--muted)]">{total.label}</div>
            <div className="tnum text-[24px] font-semibold tracking-[-0.01em]">{total.value}</div>
          </div>
        </div>
      </header>
      {linked}
      {banner}
      {status}
      <div className="grid grid-cols-1 items-start gap-4 @min-[960px]:grid-cols-[minmax(0,2.1fr)_minmax(320px,1fr)]">
        <div className="flex min-w-0 flex-col gap-4">{children}</div>
        {history}
      </div>
    </div>
  );
}

function Neighbours({ stop }: { stop: TrailStop }) {
  const t = useT();
  const near = useNeighbours(stop);
  if (!near) return null;
  return (
    <div className="flex items-center gap-1 text-[12px] text-[var(--muted)]">
      <span className="tnum mr-1">{t("docPage.placeInList", { n: near.place, total: near.total })}</span>
      <Button size="icon" variant="secondary" aria-label={t("docPage.previous")} title={t("docPage.previous")} disabled={!near.previous} onClick={near.previous ?? undefined}>
        <ChevronLeft aria-hidden className="h-4 w-4" />
      </Button>
      <Button size="icon" variant="secondary" aria-label={t("docPage.next")} title={t("docPage.next")} disabled={!near.next} onClick={near.next ?? undefined}>
        <ChevronRight aria-hidden className="h-4 w-4" />
      </Button>
    </div>
  );
}

/**
 * The page of a document once it is here, together with its history and links, so
 * that they don't push the rest down when they come. Before that: the way back to
 * the list, and what is going on.
 */
export function OpenDocument<T>({
  kind,
  id,
  query,
  children,
}: {
  kind: PageKind;
  id: number;
  query: { data: T | undefined; isError: boolean; error: unknown; refetch: () => unknown };
  children: (document: T) => React.ReactNode;
}) {
  const t = useT();
  const trail = useDocumentTrail(kind, id);
  // a draft that was just deleted is gone from the query before the page has closed
  const [last, setLast] = React.useState(query.data);
  if (query.data !== undefined && query.data !== last) setLast(query.data);
  const document = query.data ?? last;
  if (document !== undefined && !trail.isLoading) return children(document);

  const list = resolveRoute(listPath(kind))?.page.labelKey;
  return (
    // nothing is said when it only takes a moment
    <div className={cn("flex flex-col gap-4", !query.isError && "wc-skeleton-in")}>
      <Link href={listPath(kind)} className="self-start text-[13px] font-medium text-[var(--accent)] underline-offset-2 hover:underline">
        {list ? t(list) : t("docPage.toList")}
      </Link>
      {!query.isError ? (
        <LoadingState label={t("docPage.loading")} />
      ) : isApiError(query.error) && query.error.status === 404 ? (
        <EmptyState title={t("docPage.notFound")} message={t("docPage.notFoundBody")} />
      ) : (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      )}
    </div>
  );
}

/** What a button of the status card does: something here, or the way to where it is done. */
export interface StepAction {
  label: string;
  run?: () => void;
  href?: string;
  /** another document, which is added to the trail */
  stop?: Pick<TrailStop, "kind" | "id">;
  busy?: boolean;
}

/** The next step as the blue button, and what else is likely before it. */
export function StepButtons<S extends string>({ next, actions }: { next: { main?: S; other?: S }; actions: Record<S, StepAction> }) {
  const button = (step: S | undefined, variant: "primary" | "secondary") => {
    if (!step) return null;
    const { label, run, href, stop, busy } = actions[step];
    const look = { variant, className: "h-10" };
    return href || stop ? (
      <Button key={step} asChild {...look}>
        {stop ? <DocLink stop={stop}>{label}</DocLink> : <Link href={href!}>{label}</Link>}
      </Button>
    ) : (
      <Button key={step} {...look} onClick={run} disabled={busy}>
        {busy ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null}
        {label}
      </Button>
    );
  };
  return (
    <>
      {button(next.other, "secondary")}
      {button(next.main, "primary")}
    </>
  );
}

/**
 * The steps, and under them what to do next with its button. A document that is
 * made in one go has no steps: `caption` then says who made it and when.
 */
export function StatusCard({
  steps,
  status,
  history,
  label,
  caption,
  next,
  buttons,
  menu,
}: {
  steps?: readonly Step[];
  status: string;
  history: readonly HistoryEvent[];
  label: string;
  /** above the sentence, instead of "Next step" */
  caption?: React.ReactNode;
  /** what to do now, in one sentence */
  next: string;
  buttons: React.ReactNode;
  menu: MenuEntry[];
}) {
  const t = useT();
  return (
    <section aria-label={label} className="rounded-[var(--r-lg)] border border-[var(--border)] bg-[var(--surface)]">
      {steps ? <StatusLine steps={steps} status={status} history={history} label={label} /> : null}
      <div className={cn("flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-3", steps && "border-t border-[var(--border)]")}>
        <div aria-live="polite" className="min-w-0 flex-[1_1_260px]">
          <div className="tnum text-[12px] text-[var(--muted)]">{caption ?? t("docPage.nextStep")}</div>
          <div className="text-[15px] font-medium">{next}</div>
        </div>
        <div className="flex flex-wrap items-center gap-2 max-[559.98px]:w-full max-[559.98px]:flex-col-reverse max-[559.98px]:items-stretch">
          <MoreMenu entries={menu} />
          {buttons}
        </div>
      </div>
    </section>
  );
}

export interface MenuEntry {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  onSelect: () => void;
  danger?: boolean;
  /** why it can't be done now; the entry stays in its place and says so */
  blocked?: string;
}

/** Everything else that can be done with the document. */
export function MoreMenu({ entries }: { entries: MenuEntry[] }) {
  const t = useT();
  if (entries.length === 0) return null;
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button variant="secondary" className="h-10">
          {t("docPage.more")}
          <ChevronDown aria-hidden className="h-4 w-4" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="wc-menu z-[70] min-w-[230px] rounded-[var(--r-md)] border border-[var(--border-strong)] bg-[var(--surface-raised)] p-1 shadow-[var(--shadow-lg)]"
        >
          {entries.map(({ label, icon: Icon, onSelect, danger, blocked }) => (
            <DropdownMenu.Item
              key={label}
              // not `disabled`: the reason has to be reachable by keyboard
              aria-disabled={blocked ? true : undefined}
              onSelect={(e) => (blocked ? e.preventDefault() : onSelect())}
              className={cn(
                "flex min-h-10 select-none items-center gap-2 rounded-[var(--r-sm)] px-3 text-[13px] outline-none data-[highlighted]:bg-[var(--surface-sunken)] max-[1023.98px]:min-h-11",
                blocked ? "cursor-default py-2 text-[var(--muted)]" : "cursor-pointer",
                blocked ? null : danger ? "text-[var(--danger)]" : "text-[var(--foreground)]",
              )}
            >
              <Icon aria-hidden className="h-4 w-4 flex-none" />
              {blocked ? (
                <span className="max-w-[260px]">
                  {label}
                  <span className="block text-[12px]">{blocked}</span>
                </span>
              ) : (
                label
              )}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
