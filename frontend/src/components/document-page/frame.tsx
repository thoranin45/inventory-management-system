"use client";

import * as React from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { HistoryEvent } from "@/lib/api/schemas/document-trail";
import type { TrailStop } from "@/lib/doc-trail";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { DocTrail, useNeighbours } from "./doc-trail";
import { StatusLine, type Step } from "./status-line";

/**
 * The page of one order (Owner 2026-12-24): the way here, the number and the
 * amount; the documents made from it; its steps with the one thing to do next;
 * the goods; and at the right who did what.
 */
export function OrderPage({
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
  covered: boolean;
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
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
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

/** The steps, and under them what to do next with its button. */
export function StatusCard({
  steps,
  status,
  history,
  label,
  next,
  buttons,
  menu,
}: {
  steps: readonly Step[];
  status: string;
  history: readonly HistoryEvent[];
  label: string;
  /** what to do now, in one sentence */
  next: string;
  buttons: React.ReactNode;
  menu: MenuEntry[];
}) {
  const t = useT();
  return (
    <section aria-label={label} className="rounded-[var(--r-lg)] border border-[var(--border)] bg-[var(--surface)]">
      <StatusLine steps={steps} status={status} history={history} label={label} />
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-[var(--border)] px-5 py-3">
        <div aria-live="polite" className="min-w-0 flex-[1_1_260px]">
          <div className="text-[12px] text-[var(--muted)]">{t("docPage.nextStep")}</div>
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
}

/** Everything else that can be done with the order. */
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
          {entries.map(({ label, icon: Icon, onSelect, danger }) => (
            <DropdownMenu.Item
              key={label}
              onSelect={onSelect}
              className={cn(
                "flex min-h-10 cursor-pointer select-none items-center gap-2 rounded-[var(--r-sm)] px-3 text-[13px] outline-none data-[highlighted]:bg-[var(--surface-sunken)] max-[1023.98px]:min-h-11",
                danger ? "text-[var(--danger)]" : "text-[var(--foreground)]",
              )}
            >
              <Icon aria-hidden className="h-4 w-4 flex-none" />
              {label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
