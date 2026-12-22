"use client";

import * as React from "react";
import { CalendarPlus, Lock, LockOpen, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { passwordFieldClass } from "@/components/account/change-password-form";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Panel, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import type { FiscalYear } from "@/lib/api/schemas/gl";
import { businessToday, formatDisplayDate } from "@/lib/business-date";
import { fiscalYearAfter, fiscalYearName, previousDay, suggestedStart } from "@/lib/fiscal-year";
import { useI18n } from "@/lib/i18n/client";
import { useCreateFiscalYear, useDeleteFiscalYear, useFiscalYears } from "@/lib/query/gl";
import { closablePeriods, closedPeriods, ClosePeriodDialog, ReopenPeriodDialog } from "./close-periods";
import { ConfirmDelete, errorOf, Field, FormAlert, type FormError } from "./parts";

function YearDialog({ years, onClose }: { years: FiscalYear[]; onClose: () => void }) {
  const { t, locale } = useI18n();
  const create = useCreateFiscalYear();
  const [start, setStart] = React.useState(() => suggestedStart(years, businessToday()));
  const [months, setMonths] = React.useState("12");
  const [name, setName] = React.useState("");
  const [startError, setStartError] = React.useState("");
  const [formError, setFormError] = React.useState<FormError | null>(null);
  const valid = start.endsWith("-01");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!valid) {
      setStartError(t(start ? "gl.errFirstOfMonth" : "gl.errStartRequired"));
      return;
    }
    try {
      const year = await create.mutateAsync({ start_date: start, months: Number(months), name: name.trim() || null });
      toast.success(t("gl.yearSaved", { name: fiscalYearName(year.name, locale) }));
      onClose();
    } catch (error) {
      setFormError(errorOf(t, error));
    }
  };

  return (
    <DialogContent title={t("gl.addYear")} description={t("gl.yearLede")} className="w-[min(480px,94vw)]">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="fy-start" label={t("gl.yearStart")} error={startError}>
            <DateInput
              id="fy-start"
              value={start}
              onChange={(iso) => {
                setStart(iso);
                setStartError("");
              }}
              invalid={!!startError}
              describedBy={startError ? "fy-start-note" : undefined}
            />
          </Field>
          <Field id="fy-months" label={t("gl.yearMonths")}>
            <Select
              id="fy-months"
              value={months}
              onChange={setMonths}
              options={Array.from({ length: 12 }, (_, i) => 12 - i).map((n) => ({ value: String(n), label: t("gl.nMonths", { n }) }))}
            />
          </Field>
        </div>
        <Field id="fy-name" label={t("gl.yearName")} hint={t("gl.yearNameHint")}>
          <input
            id="fy-name"
            autoComplete="off"
            maxLength={40}
            aria-describedby="fy-name-note"
            className={passwordFieldClass}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </Field>
        {valid ? (
          <p className="tnum text-[12.5px] text-[var(--muted)]">
            {t("gl.yearPreview", {
              from: formatDisplayDate(start, locale),
              to: formatDisplayDate(previousDay(fiscalYearAfter(start, Number(months))), locale),
            })}
          </p>
        ) : null}
        <FormAlert error={formError} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("gl.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={create.isPending}>
            {create.isPending ? t("gl.saving") : t("gl.addYear")}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}

function YearPanel({ year, canDelete, onDelete }: { year: FiscalYear; canDelete: boolean; onDelete: () => void }) {
  const { t, locale } = useI18n();
  const name = fiscalYearName(year.name, locale);
  return (
    <Panel aria-label={t("gl.yearTitle", { name })}>
      <PanelHead
        title={t("gl.yearTitle", { name })}
        aside={`${formatDisplayDate(year.start_date, locale)} – ${formatDisplayDate(year.end_date, locale)}`}
      />
      <ul className="grid grid-cols-2 gap-2 p-[18px] sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
        {year.periods.map((p) => (
          <li key={p.id} className="flex flex-col gap-1 rounded-[var(--r-sm)] border border-[var(--border)] px-3 py-2">
            <span className="flex items-center justify-between gap-2 text-[12.5px] font-semibold">
              {t("gl.periodNo", { n: p.period_no })}
              <span className="flex items-center gap-1 text-[11.5px] font-normal text-[var(--muted)]">
                {p.status === "OPEN" ? <LockOpen aria-hidden className="h-3 w-3" /> : <Lock aria-hidden className="h-3 w-3" />}
                {p.status === "OPEN" ? t("gl.periodOpen") : t("gl.periodClosed")}
              </span>
            </span>
            <span className="tnum text-[11.5px] text-[var(--muted)]">
              {formatDisplayDate(p.start_date, locale)} – {formatDisplayDate(p.end_date, locale)}
            </span>
          </li>
        ))}
      </ul>
      {canDelete ? (
        <div className="flex justify-end px-[18px] pb-[18px]">
          <Button size="sm" variant="ghost" onClick={onDelete}>
            <Trash2 aria-hidden className="h-4 w-4 text-[var(--danger)]" />
            {t("gl.deleteYear", { name })}
          </Button>
        </div>
      ) : null}
    </Panel>
  );
}

export function FiscalYears() {
  const { t, locale } = useI18n();
  const { data, isLoading, error, refetch } = useFiscalYears();
  const remove = useDeleteFiscalYear();
  const [pending, setPending] = React.useState<
    { kind: "create" | "close" | "reopen" } | { kind: "delete"; year: FiscalYear } | null
  >(null);
  const close = () => setPending(null);

  if (isLoading) return <LoadingState />;
  if (error || !data) return <ErrorState error={error} onRetry={() => void refetch()} />;
  const closable = closablePeriods(data, businessToday());
  const closed = closedPeriods(data);
  const add = (variant: "primary" | "secondary") => (
    <Button variant={variant} onClick={() => setPending({ kind: "create" })}>
      <CalendarPlus aria-hidden className="h-4 w-4" />
      {t("gl.addYear")}
    </Button>
  );
  return (
    <div className="flex flex-col gap-4">
      {data.length ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-[70ch] text-[12.5px] text-[var(--muted)]">{t("gl.yearsIntro")}</p>
            <div className="flex flex-wrap items-center gap-2">
              {closed.length ? (
                <Button variant="ghost" onClick={() => setPending({ kind: "reopen" })}>
                  <LockOpen aria-hidden className="h-4 w-4" />
                  {t("closing.reopen")}
                </Button>
              ) : null}
              {add("secondary")}
              {closable.length ? (
                <Button variant="primary" onClick={() => setPending({ kind: "close" })}>
                  <Lock aria-hidden className="h-4 w-4" />
                  {t("closing.close")}
                </Button>
              ) : null}
            </div>
          </div>
          {data.map((year, i) => (
            <YearPanel
              key={year.id}
              year={year}
              // the server keeps the years without a gap: only the newest or the oldest can go
              canDelete={!year.has_entries && (i === 0 || i === data.length - 1)}
              onDelete={() => setPending({ kind: "delete", year })}
            />
          ))}
        </>
      ) : (
        <EmptyState title={t("gl.yearsEmptyTitle")} message={t("gl.yearsIntro")} action={add("primary")} />
      )}
      <Dialog open={pending !== null} onOpenChange={(open) => (open ? null : close())}>
        {pending?.kind === "create" ? <YearDialog years={data} onClose={close} /> : null}
        {pending?.kind === "close" && closable.length ? <ClosePeriodDialog periods={closable} onClose={close} /> : null}
        {pending?.kind === "reopen" && closed.length ? <ReopenPeriodDialog periods={closed} onClose={close} /> : null}
        {pending?.kind === "delete" ? (
          <ConfirmDelete
            title={t("gl.deleteYearTitle", { name: fiscalYearName(pending.year.name, locale) })}
            body={t("gl.deleteYearBody")}
            run={() => remove.mutateAsync(pending.year.id)}
            onDone={() => {
              toast.success(t("gl.yearDeleted", { name: fiscalYearName(pending.year.name, locale) }));
              close();
            }}
            onClose={close}
          />
        ) : null}
      </Dialog>
    </div>
  );
}
