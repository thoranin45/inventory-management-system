"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Banknote, BookCheck, CalendarClock, Plus } from "lucide-react";
import { toast } from "sonner";

import { useOpenDocument, useShowSaved } from "@/components/document-page/doc-trail";
import { useSession } from "@/components/session-provider";
import { FileCount } from "@/components/documents/attachments";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { DateInput } from "@/components/ui/date-input";
import { DateRangeInput, type DateRange } from "@/components/ui/date-range-input";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { FilterStrip } from "@/components/ui/filter-strip";
import { PageHeader } from "@/components/ui/page-header";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { SearchInput } from "@/components/ui/search-input";
import { Select } from "@/components/ui/select";
import { Banner, EmptyState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import { JOURNAL_SOURCES, type GlPosting, type JournalEntryRow, type PostingStatus } from "@/lib/api/schemas/gl";
import { isAdmin } from "@/lib/auth/permissions";
import { businessToday } from "@/lib/business-date";
import { formatDocDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useListParams } from "@/lib/list-params";
import { replaceQuery } from "@/lib/replace-query";
import { useFiscalYears, useJournalEntries, useMovePosting, usePostings, usePostingStatus, useRunPostings } from "@/lib/query/gl";
import { entryText, problemText, sourceHref, sourceLabel } from "./ledger-copy";
import { ManualEntryDrawer } from "./manual-entry-drawer";
import { errorOf, Field, FormAlert, type FormError } from "./parts";

const TABS = ["entries", "waiting", "cost"] as const;
type Tab = (typeof TABS)[number];

/** Posts what the ledger has not caught up with, one step at a time, and says how it went. */
function PostNowBanner({ status }: { status: PostingStatus }) {
  const { t } = useI18n();
  const run = useRunPostings();
  const [left, setLeft] = React.useState<number | null>(null);
  const [error, setError] = React.useState<FormError | null>(null);
  const missed = status.not_recorded > 0;
  const busy = left !== null;

  const postAll = async () => {
    setError(null);
    setLeft(status.not_recorded + status.waiting);
    try {
      let startedAt: string | null = null;
      let done = 0;
      for (;;) {
        const step = await run.mutateAsync(startedAt);
        startedAt = step.started_at;
        done += step.processed;
        setLeft(step.remaining);
        if (step.remaining === 0 || step.processed === 0) break;
      }
      toast.success(t("posting.postedAll", { n: done }));
    } catch (e) {
      setError(errorOf(t, e));
    } finally {
      setLeft(null);
    }
  };

  return (
    <Banner
      tone={missed ? "info" : "warning"}
      title={
        missed
          ? t("posting.missedTitle", { n: status.not_recorded })
          : t("posting.waitingTitle", { n: status.waiting })
      }
      actions={
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void postAll()}>
          <BookCheck aria-hidden className="h-4 w-4" />
          {busy ? t("posting.posting", { n: left }) : t(missed ? "posting.postNow" : "posting.postAgain")}
        </Button>
      }
    >
      <div className="flex flex-col gap-2">
        <p>{t(missed ? "posting.missedBody" : "posting.waitingBody")}</p>
        <FormAlert error={error} />
      </div>
    </Banner>
  );
}

function DocumentCell({ row }: { row: Pick<JournalEntryRow, "source_type" | "source_id" | "document_number"> }) {
  const { t } = useI18n();
  const href = sourceHref(row.source_type, row.source_id, row.document_number);
  return (
    <span className="flex min-w-0 flex-col">
      <span className="text-[12px] text-[var(--muted)]">{sourceLabel(t, row.source_type)}</span>
      {href ? (
        <Link href={href} className="mono w-fit underline" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          {row.document_number}
        </Link>
      ) : row.document_number ? (
        <span className="mono">{row.document_number}</span>
      ) : null}
    </span>
  );
}

type ListState = ReturnType<typeof useListParams>;

/** The source and the days, in the address like the rest of the list: coming back from an entry finds them as they were. */
function useEntryFilters() {
  const pathname = usePathname();
  const params = useSearchParams();
  const change = (patch: Partial<Record<"source" | "from" | "to", string>>) => {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(patch)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    next.delete("page");
    replaceQuery(pathname, next);
  };
  const range: DateRange = { from: params.get("from") ?? "", to: params.get("to") ?? "" };
  return { source: params.get("source") ?? "", range, change };
}

function EntriesTab({ list }: { list: ListState }) {
  const { t, locale } = useI18n();
  const { state, setSearch, setPage, cycleSort } = list;
  const { source, range, change } = useEntryFilters();
  const openEntry = useOpenDocument("JOURNAL_ENTRY");
  const { data, isLoading, isFetching, isPlaceholderData, error, refetch } = useJournalEntries(
    {
      page: state.page,
      page_size: state.pageSize,
      search: state.search || undefined,
      source_type: source || undefined,
      date_from: range.from || undefined,
      date_to: range.to || undefined,
      sort_by: state.sortBy || undefined,
      sort_order: state.sortBy ? state.sortOrder : undefined,
    },
    true,
  );

  const badge = (e: JournalEntryRow) =>
    e.reverses_entry_number ? (
      <StatusBadge tone="neutral" label={t("posting.reversal")} />
    ) : e.reversed_by_entry_number ? (
      <StatusBadge tone="neutral" label={t("posting.reversed")} />
    ) : null;
  const columns: Column<JournalEntryRow>[] = [
    {
      key: "number",
      header: t("posting.colNumber"),
      sortField: "entry_number",
      cell: (e) => (
        <span className="whitespace-nowrap">
          <span className="mono font-medium">{e.entry_number}</span>
          <FileCount n={e.attachment_count} />
        </span>
      ),
    },
    {
      key: "date",
      header: t("posting.colDate"),
      sortField: "entry_date",
      cell: (e) => <span className="mono whitespace-nowrap text-[var(--muted)]">{formatDocDate(e.entry_date, locale)}</span>,
    },
    { key: "document", header: t("posting.colSource"), cell: (e) => <DocumentCell row={e} /> },
    {
      key: "description",
      header: t("posting.colDescription"),
      secondary: true,
      cell: (e) => <span className="line-clamp-2">{entryText(t, e)}</span>,
    },
    { key: "status", header: t("posting.colStatus"), secondary: true, cell: badge },
    { key: "total", header: t("posting.colAmount"), sortField: "total", align: "right", cell: (e) => <MoneyDisplay value={e.total} /> },
  ];

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <SearchInput
          value={state.search}
          onCommit={setSearch}
          placeholder={t("posting.search")}
          ariaLabel={t("posting.search")}
          className="max-w-[320px]"
        />
        <div className="w-[220px] max-[767.98px]:w-full">
          <Select
            id="journal-source"
            ariaLabel={t("posting.sourceFilter")}
            value={source}
            onChange={(value) => change({ source: value })}
            options={[
              { value: "", label: t("posting.allSources") },
              ...JOURNAL_SOURCES.map((value) => ({ value, label: sourceLabel(t, value) })),
            ]}
          />
        </div>
        <div className="w-[280px] max-[767.98px]:w-full">
          <label htmlFor="journal-dates" className="sr-only">
            {t("posting.dateRange")}
          </label>
          <DateRangeInput
            id="journal-dates"
            from={range.from}
            to={range.to}
            onChange={(next) => change(next)}
          />
        </div>
      </div>
      <DataTable<JournalEntryRow>
        columns={columns}
        rows={data?.items ?? []}
        getRowKey={(e) => String(e.id)}
        onRowActivate={(e) => openEntry(e.id, data?.items)}
        isLoading={isLoading}
        isFetching={isFetching}
        isSwitching={isPlaceholderData}
        error={error ?? undefined}
        onRetry={() => void refetch()}
        emptyMessage={state.search || source || range.from || range.to ? t("common.emptyFilter") : t("posting.empty")}
        sort={state.sortBy ? { field: state.sortBy, order: state.sortOrder } : null}
        onSort={cycleSort}
        fitColumns
        pagination={
          data
            ? {
                page: data.pagination.page,
                pageSize: data.pagination.page_size,
                totalItems: data.pagination.total_items,
                totalPages: data.pagination.total_pages,
                onPageChange: setPage,
              }
            : undefined
        }
        renderCard={(e) => ({
          title: (
            <>
              <span className="mono">{e.entry_number}</span>
              <FileCount n={e.attachment_count} />
            </>
          ),
          badge: badge(e),
          meta: (
            <>
              <span>{formatDocDate(e.entry_date, locale)}</span>
              <span className="min-w-0">
                {sourceLabel(t, e.source_type)} · {entryText(t, e)}
              </span>
              <span className="ml-auto">
                <MoneyDisplay value={e.total} className="font-semibold text-[var(--foreground)]" />
              </span>
            </>
          ),
        })}
      />
    </>
  );
}

/** Post a document whose own period is closed on a later date, by default the first day of the next open period. */
function MoveDialog({ posting, onClose }: { posting: GlPosting; onClose: () => void }) {
  const { t, locale } = useI18n();
  const move = useMovePosting();
  const years = useFiscalYears();
  const [picked, setPicked] = React.useState<string | null>(null);
  const [error, setError] = React.useState<FormError | null>(null);
  // problem_detail is the day whose period is closed: the document's own day, or the day it was voided
  const due = posting.problem_detail ?? posting.entry_date;
  const firstOpen = (years.data ?? [])
    .flatMap((year) => year.periods)
    .filter((p) => p.status === "OPEN" && p.start_date > due && p.start_date <= businessToday())
    .map((p) => p.start_date)
    .sort()[0];
  const date = picked ?? firstOpen ?? businessToday();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!date) return;
    setError(null);
    move.mutateAsync({ id: posting.id, entry_date: date }).then(
      () => {
        toast.success(t("posting.moved", { doc: posting.document_number ?? "", date: formatDocDate(date, locale) }));
        onClose();
      },
      (e) => setError(errorOf(t, e)),
    );
  };
  return (
    <DialogContent title={t("posting.moveTitle")} description={t("posting.moveLede", { doc: posting.description })}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field id="move-date" label={t("posting.moveDate")}>
          <DateInput id="move-date" value={date} onChange={setPicked} max={businessToday()} />
        </Field>
        <FormAlert error={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("gl.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={!date || move.isPending}>
            {move.isPending ? t("gl.saving") : t("posting.move")}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}

function PostingsTab({ list, show }: { list: ListState; show: "waiting" | "cost_missing" }) {
  const { t, locale } = useI18n();
  const { state, setPage } = list;
  const { data, isLoading, isFetching, isPlaceholderData, error, refetch } = usePostings({ show, page: state.page, page_size: state.pageSize }, true);
  const [moving, setMoving] = React.useState<GlPosting | null>(null);
  const openEntry = useOpenDocument("JOURNAL_ENTRY");
  const waiting = show === "waiting";
  const reason = (p: GlPosting) => (
    <span>
      {p.status === "REVERSE_WAITING" ? <span className="block text-[12px] text-[var(--muted)]">{t("posting.reverseWaiting")}</span> : null}
      {problemText(t, p, locale)}
      {p.problem === "PERIOD_CLOSED" ? (
        <Button size="sm" variant="secondary" className="mt-1 flex w-fit" onClick={() => setMoving(p)}>
          <CalendarClock aria-hidden className="h-4 w-4" />
          {t("posting.moveOpen")}
        </Button>
      ) : null}
    </span>
  );
  const entry = (p: GlPosting) =>
    p.journal_entry_id === null ? (
      <span className="text-[var(--muted)]">—</span>
    ) : (
      <button type="button" className="mono underline" onClick={() => openEntry(p.journal_entry_id!)}>
        {p.entry_number}
      </button>
    );
  const columns: Column<GlPosting>[] = [
    {
      key: "date",
      header: t("posting.colDate"),
      cell: (p) => <span className="mono whitespace-nowrap text-[var(--muted)]">{formatDocDate(p.entry_date, locale)}</span>,
    },
    { key: "document", header: t("posting.colDocument"), cell: (p) => <DocumentCell row={p} /> },
    { key: "description", header: t("posting.colDescription"), secondary: true, cell: (p) => <span className="line-clamp-2">{p.description}</span> },
    waiting
      ? { key: "reason", header: t("posting.colReason"), cell: reason }
      : { key: "entry", header: t("posting.colNumber"), cell: entry },
    { key: "total", header: t("posting.colAmount"), align: "right", cell: (p) => <MoneyDisplay value={p.total} /> },
  ];
  return (
    <>
      {waiting ? null : <p className="max-w-[80ch] text-[12.5px] text-[var(--muted)]">{t("posting.costBody")}</p>}
      <DataTable<GlPosting>
        columns={columns}
        rows={data?.items ?? []}
        getRowKey={(p) => String(p.id)}
        isLoading={isLoading}
        isFetching={isFetching}
        isSwitching={isPlaceholderData}
        error={error ?? undefined}
        onRetry={() => void refetch()}
        emptyMessage={t(waiting ? "posting.emptyWaiting" : "posting.emptyCost")}
        fitColumns
        pagination={
          data
            ? {
                page: data.pagination.page,
                pageSize: data.pagination.page_size,
                totalItems: data.pagination.total_items,
                totalPages: data.pagination.total_pages,
                onPageChange: setPage,
              }
            : undefined
        }
        renderCard={(p) => ({
          title: <DocumentCell row={p} />,
          meta: (
            <>
              <span>{formatDocDate(p.entry_date, locale)}</span>
              <span className="min-w-0">{waiting ? reason(p) : entry(p)}</span>
              <span className="ml-auto">
                <MoneyDisplay value={p.total} className="font-semibold text-[var(--foreground)]" />
              </span>
            </>
          ),
        })}
      />
      <Dialog open={moving !== null} onOpenChange={(open) => (open ? null : setMoving(null))}>
        {moving ? <MoveDialog posting={moving} onClose={() => setMoving(null)} /> : null}
      </Dialog>
    </>
  );
}

/** GL1-GL2: the journal, entries made by hand, and the documents that could not be posted to it (Admin only). */
export function JournalView() {
  const { t } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const list = useListParams({ sortOrder: "desc", filter: "entries", filterKey: "tab" });
  const tab: Tab = TABS.find((key) => key === list.state.filter) ?? "entries";
  const status = usePostingStatus(admin);
  const [writing, setWriting] = React.useState(false);
  const showSaved = useShowSaved(null);

  if (!admin) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("posting.title")} />
        <EmptyState title={t("gl.adminsOnlyTitle")} message={t("posting.adminsOnlyBody")} />
      </div>
    );
  }
  const now = status.data;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("posting.title")}
        subtitle={t("posting.subtitle")}
        actions={
          <>
            <Button asChild>
              <Link href="/money">
                <Banknote aria-hidden className="h-4 w-4" />
                {t("money.title")}
              </Link>
            </Button>
            <Button variant="primary" onClick={() => setWriting(true)}>
              <Plus aria-hidden className="h-4 w-4" />
              {t("entry.new")}
            </Button>
          </>
        }
      />
      {now && !now.enabled ? (
        <Banner
          tone="info"
          title={t("posting.offTitle")}
          actions={
            <Button asChild size="sm" variant="primary">
              <Link href="/accounting-setup?tab=posting">{t("posting.goToSetup")}</Link>
            </Button>
          }
        >
          {t("posting.offBody")}
        </Banner>
      ) : null}
      {now?.enabled && now.not_recorded + now.waiting > 0 ? <PostNowBanner status={now} /> : null}
      <FilterStrip
        ariaLabel={t("posting.tabs")}
        value={tab}
        onChange={list.setFilter}
        options={[
          { key: "entries", label: t("posting.tabEntries") },
          { key: "waiting", label: t("posting.tabWaiting", { n: now?.waiting ?? 0 }) },
          { key: "cost", label: t("posting.tabCost", { n: now?.cost_missing ?? 0 }) },
        ]}
      />
      {/* keyed: another tab's panel fades in */}
      <div key={tab} className="wc-view-in flex flex-col gap-5">
        {tab === "entries" ? <EntriesTab list={list} /> : null}
        {tab === "waiting" ? <PostingsTab key="waiting" list={list} show="waiting" /> : null}
        {tab === "cost" ? <PostingsTab key="cost" list={list} show="cost_missing" /> : null}
      </div>
      <ManualEntryDrawer
        open={writing}
        copy={null}
        onClose={() => setWriting(false)}
        onPosted={(entry) => {
          setWriting(false);
          showSaved("JOURNAL_ENTRY", entry.id);
        }}
      />
    </div>
  );
}
