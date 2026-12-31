"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";

import { Field } from "@/components/invoices/doc-parts";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { FilterStrip } from "@/components/ui/filter-strip";
import { PageHeader } from "@/components/ui/page-header";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { PAY_RUN_FILTER_TABS, type PayRunRow } from "@/lib/api/schemas/payroll";
import { businessToday } from "@/lib/business-date";
import { addMonths } from "@/lib/date-text";
import { formatDocDate } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { useListParams } from "@/lib/list-params";
import { useCreatePayRun, usePayCandidates, usePayRuns } from "@/lib/query/payroll";
import { FormButtons } from "./employee-form";
import { basisKey, MonthSelect, monthText, OwnerBadge, PayRunBadge, PayrollError, PayrollGate } from "./payroll-parts";

/** `/payroll`: one run a month. */
export function PayRunsView() {
  const t = useT();
  return (
    <PayrollGate title={t("payroll.runsTitle")}>
      <Runs />
    </PayrollGate>
  );
}

function Runs() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const { state, setPage, setFilter, cycleSort } = useListParams({ sortOrder: "desc", filter: "all", filterKey: "status" });
  const filter = (PAY_RUN_FILTER_TABS as readonly string[]).includes(state.filter ?? "") ? state.filter! : "all";
  const { data, isLoading, isFetching, isPlaceholderData, isError, error, refetch } = usePayRuns({
    page: state.page,
    page_size: state.pageSize,
    status: filter === "all" ? undefined : filter,
    sort_by: state.sortBy || undefined,
    sort_order: state.sortBy ? state.sortOrder : undefined,
  });
  const [starting, setStarting] = React.useState(false);

  const number = (r: PayRunRow) => (r.run_number ? <span className="mono">{r.run_number}</span> : <span className="text-[var(--muted)]">{t("payroll.draftNumber")}</span>);
  const columns: Column<PayRunRow>[] = [
    { key: "month", header: t("payroll.colMonth"), sortField: "period_month", cell: (r) => <span className="font-medium">{monthText(r.period_month, locale)}</span> },
    { key: "number", header: t("payroll.colNumber"), cell: number },
    { key: "status", header: t("payroll.colStatus"), cell: (r) => <PayRunBadge status={r.status} /> },
    { key: "people", header: t("payroll.colPeople"), align: "right", secondary: true, cell: (r) => <span className="tnum">{r.headcount}</span> },
    { key: "pay_date", header: t("payroll.colPayDate"), sortField: "pay_date", secondary: true, cell: (r) => formatDocDate(r.pay_date, locale) },
    { key: "net", header: t("payroll.colNet"), sortField: "net_total", align: "right", cell: (r) => <MoneyDisplay value={r.net_total} /> },
  ];
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("payroll.runsTitle")}
        subtitle={t("payroll.runsSubtitle")}
        actions={
          <Button variant="primary" onClick={() => setStarting(true)}>
            <Plus aria-hidden className="h-4 w-4" />
            {t("payroll.newRun")}
          </Button>
        }
      />
      <FilterStrip
        ariaLabel={t("payroll.filterLabel")}
        options={PAY_RUN_FILTER_TABS.map((key) => ({ key, label: key === "all" ? t("orders.tabAll") : t(`payroll.status_${key}`) }))}
        value={filter}
        onChange={setFilter}
      />
      <DataTable
        columns={columns}
        rows={data?.items ?? []}
        getRowKey={(r) => String(r.id)}
        onRowActivate={(r) => router.push(`/payroll/${r.id}`)}
        isLoading={isLoading}
        isFetching={isFetching}
        isSwitching={isPlaceholderData}
        error={isError ? error : undefined}
        onRetry={() => void refetch()}
        emptyMessage={filter === "all" ? t("payroll.runsEmpty") : t("common.emptyFilter")}
        sort={state.sortBy ? { field: state.sortBy, order: state.sortOrder } : null}
        onSort={cycleSort}
        tabletLayout="table"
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
        renderCard={(r) => ({
          title: monthText(r.period_month, locale),
          badge: <PayRunBadge status={r.status} />,
          meta: (
            <>
              <span>{number(r)}</span>
              <span>{t("payroll.people", { n: r.headcount })}</span>
              <span><MoneyDisplay value={r.net_total} className="font-medium" /></span>
            </>
          ),
        })}
      />
      <Dialog open={starting} onOpenChange={setStarting}>
        <DialogContent title={t("payroll.newRunTitle")} className="w-[min(520px,94vw)]">
          <StartRun onClose={() => setStarting(false)} onMade={(id) => router.push(`/payroll/${id}`)} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The month, and who of it is paid: everyone who can be, unless taken out. */
function StartRun({ onClose, onMade }: { onClose: () => void; onMade: (id: number) => void }) {
  const { t, locale } = useI18n();
  const thisMonth = `${businessToday().slice(0, 8)}01`;
  const [month, setMonth] = React.useState(thisMonth);
  const [out, setOut] = React.useState<ReadonlySet<number>>(new Set());
  const people = usePayCandidates(month);
  const create = useCreatePayRun();
  const items = people.data ?? [];
  const chosen = items.filter((p) => !p.problem && !out.has(p.employee_id)).map((p) => p.employee_id);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    create.mutate({ period_month: month, employee_ids: chosen }, {
      onSuccess: (run) => {
        onClose();
        onMade(run.id);
      },
    });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <Field label={t("payroll.month")} htmlFor="run-month">
        <MonthSelect id="run-month" value={month} onChange={setMonth} from={addMonths(thisMonth, -23)} to={addMonths(thisMonth, 1)} />
      </Field>
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-[12px] font-semibold text-[var(--muted)]">{t("payroll.pickPeople")}</legend>
        {people.isError ? (
          <ErrorState error={people.error} onRetry={() => void people.refetch()} compact />
        ) : !people.data ? (
          <LoadingState label={t("payroll.loading")} />
        ) : items.length === 0 ? (
          <p className="text-[13px] text-[var(--muted)]">{t("payroll.nobody")}</p>
        ) : (
          items.map((p) => (
            <label key={p.employee_id} className="flex min-h-11 items-center gap-3 border-b border-[var(--border)] py-2 text-[13px] last:border-b-0">
              <input
                type="checkbox"
                className="h-4 w-4"
                disabled={p.problem !== null}
                checked={p.problem === null && !out.has(p.employee_id)}
                onChange={(e) => {
                  const next = new Set(out);
                  if (e.currentTarget.checked) next.delete(p.employee_id);
                  else next.add(p.employee_id);
                  setOut(next);
                }}
              />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2 font-medium">{p.full_name}<OwnerBadge kind={p.kind} /></span>
                <span className="block text-[12px] text-[var(--muted)]">
                  {p.problem ? t(`payroll.problem_${p.problem}`, { number: p.run_number ?? monthText(month, locale) }) : p.pay_basis ? t(basisKey(p.pay_basis)) : null}
                </span>
              </span>
              <MoneyDisplay value={p.amount} />
            </label>
          ))
        )}
      </fieldset>
      <PayrollError error={create.error} />
      <FormButtons busy={create.isPending} blocked={chosen.length === 0} onCancel={onClose} label={t("payroll.createRun")} />
    </form>
  );
}
