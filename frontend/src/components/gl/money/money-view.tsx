"use client";

import * as React from "react";
import Link from "next/link";
import { FolderTree, ListPlus } from "lucide-react";

import { useOpenDocument } from "@/components/document-page/doc-trail";
import { useSession } from "@/components/session-provider";
import { FileCount } from "@/components/documents/attachments";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { PageHeader } from "@/components/ui/page-header";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import type { JournalEntryRow } from "@/lib/api/schemas/gl";
import { isAdmin } from "@/lib/auth/permissions";
import { formatDocDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useListParams } from "@/lib/list-params";
import { useAddSuggestedQuickEntries, useGlAccounts, useJournalEntries, useQuickEntries } from "@/lib/query/gl";
import { entryText } from "../ledger-copy";
import { errorOf, FormAlert } from "../parts";
import { QuickEntryForm } from "./quick-entry-form";
import { moneyAccounts } from "./quick-entry-model";

const PAGE_SIZE = 10;

function Recent() {
  const { t, locale } = useI18n();
  const { state: at, setPage } = useListParams({ pageSize: PAGE_SIZE });
  const openEntry = useOpenDocument("JOURNAL_ENTRY");
  const { data, isLoading, isFetching, isPlaceholderData, error, refetch } = useJournalEntries(
    { source_type: "MANUAL", page: at.page, page_size: PAGE_SIZE, sort_by: "entry_number", sort_order: "desc" },
    true,
  );
  const state = (e: JournalEntryRow) =>
    e.reverses_entry_number ? (
      <StatusBadge tone="neutral" label={t("posting.reversal")} />
    ) : e.reversed_by_entry_number ? (
      <StatusBadge tone="neutral" label={t("posting.reversed")} />
    ) : null;
  const columns: Column<JournalEntryRow>[] = [
    {
      key: "date",
      header: t("posting.colDate"),
      cell: (e) => <span className="mono whitespace-nowrap text-[var(--muted)]">{formatDocDate(e.entry_date, locale)}</span>,
    },
    {
      key: "what",
      header: t("money.colWhat"),
      cell: (e) => (
        <span className="flex flex-wrap items-center gap-2">
          <span className="line-clamp-2">{entryText(t, e)}</span>
          <FileCount n={e.attachment_count} />
          {state(e)}
        </span>
      ),
    },
    { key: "amount", header: t("posting.colAmount"), align: "right", cell: (e) => <MoneyDisplay value={e.total} /> },
  ];
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-labelledby="money-recent">
      <div>
        <h2 id="money-recent" className="text-[14px] font-semibold">
          {t("money.recent")}
        </h2>
        <p className="text-[12.5px] text-[var(--muted)]">{t("money.recentHint")}</p>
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
        emptyMessage={t("money.recentEmpty")}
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
              {entryText(t, e)}
              <FileCount n={e.attachment_count} />
            </>
          ),
          badge: state(e),
          meta: (
            <>
              <span>{formatDocDate(e.entry_date, locale)}</span>
              <span className="ml-auto">
                <MoneyDisplay value={e.total} className="font-semibold text-[var(--foreground)]" />
              </span>
            </>
          ),
        })}
      />
    </section>
  );
}

function Loaded() {
  const { t } = useI18n();
  const chart = useGlAccounts();
  const quick = useQuickEntries();
  const suggest = useAddSuggestedQuickEntries();
  if (chart.isLoading || quick.isLoading) return <LoadingState />;
  if (!chart.data || !quick.data) {
    return (
      <ErrorState
        error={chart.error ?? quick.error}
        onRetry={() => {
          void chart.refetch();
          void quick.refetch();
        }}
      />
    );
  }
  if (chart.data.length === 0) {
    return (
      <EmptyState
        title={t("posting.noChartTitle")}
        message={t("money.noChartBody")}
        action={
          <Button asChild variant="primary">
            <Link href="/accounting-setup">
              <FolderTree aria-hidden className="h-4 w-4" />
              {t("posting.goToChart")}
            </Link>
          </Button>
        }
      />
    );
  }
  if (moneyAccounts(chart.data).length === 0 || quick.data.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        <EmptyState
          title={t("money.notReadyTitle")}
          message={t(suggest.isSuccess ? "money.notReadyByHand" : "money.notReadyBody")}
          action={
            suggest.isSuccess ? (
              <Button asChild variant="primary">
                <Link href="/accounting-setup?tab=everyday">{t("money.goToList")}</Link>
              </Button>
            ) : (
              <Button variant="primary" disabled={suggest.isPending} onClick={() => suggest.mutate()}>
                <ListPlus aria-hidden className="h-4 w-4" />
                {suggest.isPending ? t("gl.saving") : t("money.addSuggested")}
              </Button>
            )
          }
        />
        <FormAlert error={suggest.error ? errorOf(t, suggest.error) : null} />
      </div>
    );
  }
  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,560px)_minmax(0,1fr)]">
      <QuickEntryForm chart={chart.data} entries={quick.data} />
      <Recent />
    </div>
  );
}

/** Money in and out that no document covers, for people who don't know debit and credit (Admin only). */
export function MoneyView() {
  const { t } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("money.title")} subtitle={admin ? t("money.subtitle") : undefined} />
      {admin ? <Loaded /> : <EmptyState title={t("gl.adminsOnlyTitle")} message={t("money.adminsOnlyBody")} />}
    </div>
  );
}
