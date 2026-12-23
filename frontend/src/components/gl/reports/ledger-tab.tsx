"use client";

import * as React from "react";

import { DataTable, type Column } from "@/components/ui/data-table";
import { Select } from "@/components/ui/select";
import { EmptyState, ErrorState } from "@/components/ui/states";
import type { LedgerRow } from "@/lib/api/schemas/gl-reports";
import { formatDocDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useGlAccounts } from "@/lib/query/gl";
import { useAccountLedger } from "@/lib/query/gl-reports";
import { entryText } from "../ledger-copy";
import { accountName, Field } from "../parts";
import type { Period } from "./report-params";
import { Amount, Balance, Figure } from "./report-parts";

function AccountLedger({
  account,
  period,
  page,
  onPage,
  onOpenEntry,
}: {
  account: number;
  period: Period;
  page: number;
  onPage: (page: number) => void;
  onOpenEntry: (id: number) => void;
}) {
  const { t, locale } = useI18n();
  const { data, isLoading, isFetching, isPlaceholderData, error, refetch } = useAccountLedger({
    account_id: account,
    date_from: period.from,
    date_to: period.to,
    page,
  });
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;

  // An entry from a document already names the customer or supplier in its description.
  const text = (row: LedgerRow) => {
    const description = entryText(t, row);
    const more = [row.note, row.party && !description.includes(row.party) ? row.party : null].filter(Boolean);
    return (
      <>
        {description}
        {more.length > 0 ? <span className="text-[var(--muted)]"> · {more.join(" · ")}</span> : null}
      </>
    );
  };
  const columns: Column<LedgerRow>[] = [
    {
      key: "date",
      header: t("posting.colDate"),
      cell: (row) => <span className="mono whitespace-nowrap text-[var(--muted)]">{formatDocDate(row.entry_date, locale)}</span>,
    },
    { key: "number", header: t("posting.colNumber"), cell: (row) => <span className="mono whitespace-nowrap">{row.entry_number}</span> },
    { key: "description", header: t("posting.colDescription"), cell: text },
    { key: "debit", header: t("posting.debit"), align: "right", cell: (row) => <Amount value={row.debit} /> },
    { key: "credit", header: t("posting.credit"), align: "right", cell: (row) => <Amount value={row.credit} /> },
    { key: "balance", header: t("glReports.balance"), align: "right", cell: (row) => <Balance value={row.balance} /> },
  ];
  return (
    <>
      {data ? (
        <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4" aria-busy={isFetching}>
          <Figure label={t("glReports.broughtOn", { date: formatDocDate(data.date_from, locale) })} help="brought">
            <Balance value={data.brought} />
          </Figure>
          <Figure label={t("posting.debit")} help="debit">
            <Amount value={data.debit} zero />
          </Figure>
          <Figure label={t("posting.credit")} help="credit">
            <Amount value={data.credit} zero />
          </Figure>
          <Figure label={t("glReports.closingOn", { date: formatDocDate(data.date_to, locale) })} strong>
            <Balance value={data.closing} />
          </Figure>
        </dl>
      ) : null}
      <DataTable<LedgerRow>
        columns={columns}
        rows={data?.items ?? []}
        getRowKey={(row) => `${row.entry_id}-${row.line_no}`}
        onRowActivate={(row) => onOpenEntry(row.entry_id)}
        isLoading={isLoading}
        isFetching={isFetching}
        isSwitching={isPlaceholderData}
        emptyMessage={t("glReports.noLines")}
        fitColumns
        pagination={
          data
            ? {
                page: data.pagination.page,
                pageSize: data.pagination.page_size,
                totalItems: data.pagination.total_items,
                totalPages: data.pagination.total_pages,
                onPageChange: onPage,
              }
            : undefined
        }
        renderCard={(row) => ({
          title: <span className="mono">{row.entry_number}</span>,
          meta: (
            <>
              <span>{formatDocDate(row.entry_date, locale)}</span>
              <span className="min-w-0">{text(row)}</span>
              <span className="ml-auto text-right">
                {Number(row.debit) !== 0 ? t("posting.debit") : t("posting.credit")}{" "}
                <Amount value={Number(row.debit) !== 0 ? row.debit : row.credit} zero className="font-semibold text-[var(--foreground)]" />
                <span className="block">
                  {t("glReports.balance")} <Balance value={row.balance} />
                </span>
              </span>
            </>
          ),
        })}
      />
    </>
  );
}

/** Every line of one account, with the balance after each. */
export function LedgerTab({
  account,
  period,
  page,
  onAccount,
  onPage,
  onOpenEntry,
}: {
  account: number | null;
  period: Period;
  page: number;
  onAccount: (id: number) => void;
  onPage: (page: number) => void;
  onOpenEntry: (id: number) => void;
}) {
  const { t, locale } = useI18n();
  const chart = useGlAccounts();
  const options = (chart.data ?? [])
    .filter((a) => !a.is_group)
    .map((a) => ({ value: String(a.id), label: `${a.code} ${accountName(a, locale)}` }));
  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-[80ch] text-[12.5px] text-[var(--muted)]">{t("glReports.aboutLedger")}</p>
      <div className="w-full max-w-[420px]">
        <Field id="ledger-account" label={t("gl.colAccount")}>
          <Select
            id="ledger-account"
            ariaLabel={t("gl.colAccount")}
            value={account === null ? "" : String(account)}
            onChange={(value) => onAccount(Number(value))}
            options={options}
            placeholder={t("posting.chooseAccount")}
          />
        </Field>
      </div>
      {account === null ? (
        <EmptyState title={t("glReports.chooseTitle")} message={t("glReports.chooseBody")} />
      ) : (
        <AccountLedger key={account} account={account} period={period} page={page} onPage={onPage} onOpenEntry={onOpenEntry} />
      )}
    </div>
  );
}
