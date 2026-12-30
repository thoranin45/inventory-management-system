"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ChevronRight } from "lucide-react";

import type { DocKind, PageKind } from "@/lib/api/schemas/document-trail";
import {
  documentHref,
  followTrail,
  listPath,
  same,
  SHOWN_STOPS,
  startFrom,
  startTrail,
  useArrival,
  useDocTrail,
  type TrailStop,
} from "@/lib/doc-trail";
import { useT } from "@/lib/i18n/client";
import { resolveRoute } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { KIND_LABEL } from "./kinds";

const plainClick = (e: React.MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/** A link from the document on the screen to another one, which is added to the trail. */
export function DocLink({
  stop,
  onClick,
  ...props
}: { stop: Pick<TrailStop, "kind" | "id"> } & Omit<React.ComponentProps<typeof Link>, "href">) {
  return (
    <Link
      href={documentHref(stop.kind, stop.id)}
      onClick={(e) => {
        onClick?.(e);
        if (plainClick(e)) followTrail(); // a new tab starts its own trail
      }}
      {...props}
    />
  );
}

const crumb =
  "min-w-0 truncate rounded-[var(--r-xs)] font-medium text-[var(--accent)] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[var(--focus)]";
const ITEM =
  "flex min-h-9 cursor-pointer select-none items-center gap-2 rounded-[var(--r-sm)] px-2 text-[13px] text-[var(--foreground)] outline-none data-[highlighted]:bg-[var(--surface-sunken)] max-[1023.98px]:min-h-11";

/**
 * "Sales orders > SO-000122 > INV-2026-0122 > RC-2026-0112": each step can be
 * pressed to go back to it. The list and the last three documents are shown;
 * older ones are in the "…" menu.
 */
export function DocTrail({ stop, className }: { stop: TrailStop; className?: string }) {
  const t = useT();
  useArrival(stop);
  const { list, stops } = useDocTrail(stop);

  const listHref = list?.href ?? listPath(stops[0].kind);
  const listLabel = resolveRoute(listHref.split("?")[0])?.page.labelKey;
  const folded = stops.slice(0, -SHOWN_STOPS);
  const shown = stops.slice(-SHOWN_STOPS);
  const last = stops.length - 1;
  const kindOf = (kind: DocKind) => t(KIND_LABEL[kind]);
  const arrow = <ChevronRight aria-hidden className="h-[14px] w-[14px] flex-none text-[var(--faint)]" />;
  return (
    <nav aria-label={t("docPage.trail")} className={cn("min-w-0", className)}>
      <ol className="flex min-w-0 flex-wrap items-center gap-x-[6px] gap-y-1 text-[13px]">
        <li className="flex min-w-0 items-center gap-[6px]">
          <Link href={listHref} className={crumb}>
            {listLabel ? t(listLabel) : t("docPage.toList")}
          </Link>
          {arrow}
        </li>
        {folded.length > 0 ? (
          <li className="flex items-center gap-[6px]">
            <DropdownMenu.Root modal={false}>
              <DropdownMenu.Trigger asChild>
                <button type="button" className={cn(crumb, "min-h-6 px-1")} aria-label={t("docPage.trailMore", { n: folded.length })}>
                  …
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="start"
                  sideOffset={6}
                  collisionPadding={8}
                  className="wc-menu z-[70] min-w-[220px] rounded-[var(--r-md)] border border-[var(--border-strong)] bg-[var(--surface-raised)] p-1 shadow-[var(--shadow-lg)]"
                >
                  {folded.map((s) => (
                    <DropdownMenu.Item key={`${s.kind}-${s.id}`} asChild>
                      <DocLink stop={s} className={ITEM}>
                        <span className="mono font-medium">{s.number}</span>
                        <span className="text-[var(--muted)]">{kindOf(s.kind)}</span>
                      </DocLink>
                    </DropdownMenu.Item>
                  ))}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            {arrow}
          </li>
        ) : null}
        {shown.map((s) => (
          <li key={`${s.kind}-${s.id}`} className="flex min-w-0 items-center gap-[6px]">
            {same(s, stops[last]) ? (
              <span aria-current="page" className="mono min-w-0 truncate font-semibold text-[var(--foreground)]">
                {s.number}
              </span>
            ) : (
              <>
                <DocLink stop={s} className={cn(crumb, "mono")} title={`${kindOf(s.kind)} ${s.number}`}>
                  {s.number}
                </DocLink>
                {arrow}
              </>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** The documents before and after this one in the list it was opened from. */
export function useNeighbours(stop: TrailStop) {
  const router = useRouter();
  const { list, at } = useDocTrail(stop);
  if (!list || at !== 0 || list.kind !== stop.kind) return null;
  const place = list.ids.indexOf(stop.id);
  if (place < 0 || list.ids.length < 2) return null;
  const to = (id: number | undefined) =>
    id === undefined
      ? null
      : () => {
          startFrom(list);
          // the browser's Back then goes to the list, not through every document looked at
          router.replace(documentHref(stop.kind, id));
        };
  return { place: place + 1, total: list.ids.length, previous: to(list.ids[place - 1]), next: to(list.ids[place + 1]) };
}

/** For a list whose rows open a page: notes the list, then goes there. */
export function useOpenDocument(kind: PageKind) {
  const router = useRouter();
  return (id: number, rows: { id: number }[] = []) => {
    startTrail(kind, rows);
    router.push(documentHref(kind, id));
  };
}

/**
 * What was just saved is shown on its own page. `page`: the document whose page this
 * is, null on a list; when it is that very one, there is nowhere to go.
 */
export function useShowSaved(page: TrailStop | null) {
  const router = useRouter();
  return (kind: PageKind, id: number) => {
    if (page && same(page, { kind, id })) return;
    if (page) followTrail();
    else startTrail(kind);
    router.push(documentHref(kind, id));
  };
}
