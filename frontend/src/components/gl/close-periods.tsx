"use client";

import * as React from "react";
import Link from "next/link";
import { CircleAlert, TriangleAlert } from "lucide-react";
import { toast } from "sonner";

import { passwordFieldClass } from "@/components/account/change-password-form";
import { Button } from "@/components/ui/button";
import { DialogContent } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/states";
import type { CloseCheck, FiscalYear } from "@/lib/api/schemas/gl";
import { formatMonthTitle } from "@/lib/date-text";
import { useI18n } from "@/lib/i18n/client";
import type { Locale } from "@/lib/i18n/config";
import { useCloseCheck, useClosePeriod, useReopenPeriod } from "@/lib/query/gl";
import { errorOf, Field, FormAlert, type FormError } from "./parts";

type Period = FiscalYear["periods"][number];

/** A period is one calendar month: "January 2027". */
const monthOf = (period: Pick<Period, "start_date">, locale: Locale) =>
  formatMonthTitle(Number(period.start_date.slice(0, 4)), Number(period.start_date.slice(5, 7)), locale);

/** Every period, oldest first. */
const inOrder = (years: FiscalYear[]) =>
  years.flatMap((year) => year.periods).sort((a, b) => a.start_date.localeCompare(b.start_date));

/** Open periods that have ended. */
export const closablePeriods = (years: FiscalYear[], today: string) =>
  inOrder(years).filter((p) => p.status === "OPEN" && p.end_date < today);

export const closedPeriods = (years: FiscalYear[]) => inOrder(years).filter((p) => p.status === "CLOSED");

function rangeText(periods: Pick<Period, "start_date">[], locale: Locale) {
  const first = monthOf(periods[0], locale);
  const last = monthOf(periods[periods.length - 1], locale);
  return first === last ? first : `${first} – ${last}`;
}

function Findings({ check }: { check: CloseCheck }) {
  const { t, locale } = useI18n();
  return (
    <div className="flex flex-col gap-3 text-[13px]">
      <p className="font-medium">{t("closing.willClose", { n: check.periods.length, range: rangeText(check.periods, locale) })}</p>
      {check.problems.length + check.warnings.length ? (
        <ul className="flex flex-col gap-2">
          {check.problems.map((p) => (
            <li key={p.code} className="flex items-start gap-2 text-[var(--danger)]">
              <CircleAlert aria-hidden className="mt-[2px] h-4 w-4 flex-none" />
              <span>{t(`closing.problem_${p.code}`, { n: p.count })}</span>
            </li>
          ))}
          {check.warnings.map((w) => (
            <li key={w.code} className="flex items-start gap-2 text-[var(--warning)]">
              <TriangleAlert aria-hidden className="mt-[2px] h-4 w-4 flex-none" />
              <span>{t(`closing.warning_${w.code}`, { n: w.count })}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[var(--muted)]">{t("closing.allPosted")}</p>
      )}
      {check.problems.some((p) => p.code !== "NOT_ENDED") ? (
        <Link href="/journal?tab=waiting" className="w-fit underline">
          {t("closing.goToJournal")}
        </Link>
      ) : null}
    </div>
  );
}

function CloseBody({ periodId, onClose }: { periodId: number; onClose: () => void }) {
  const { t, locale } = useI18n();
  const check = useCloseCheck(periodId);
  const close = useClosePeriod();
  const [formError, setFormError] = React.useState<FormError | null>(null);

  const confirm = () => {
    setFormError(null);
    close.mutateAsync(periodId).then(
      ({ periods }) => {
        toast.success(t("closing.closed", { range: rangeText(periods, locale) }));
        onClose();
      },
      (error) => {
        setFormError(errorOf(t, error));
        void check.refetch();
      },
    );
  };
  return (
    <>
      {check.isLoading ? <LoadingState /> : null}
      {check.error ? <ErrorState error={check.error} onRetry={() => void check.refetch()} /> : null}
      {check.data ? <Findings check={check.data} /> : null}
      <FormAlert error={formError} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>
          {t("gl.cancel")}
        </Button>
        <Button
          type="button"
          variant="primary"
          disabled={!check.data || check.data.problems.length > 0 || close.isPending}
          onClick={confirm}
        >
          {close.isPending ? t("gl.saving") : t("closing.close")}
        </Button>
      </div>
    </>
  );
}

/** Close every open period up to the chosen one, once the ledger says it can. */
export function ClosePeriodDialog({ periods, onClose }: { periods: Period[]; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [chosen, setChosen] = React.useState(String(periods[0].id));
  return (
    <DialogContent title={t("closing.closeTitle")} description={t("closing.closeLede")} className="w-[min(500px,94vw)]">
      <Field id="close-until" label={t("closing.closeUntil")}>
        <Select
          id="close-until"
          value={chosen}
          onChange={setChosen}
          options={periods.map((p) => ({ value: String(p.id), label: monthOf(p, locale) }))}
        />
      </Field>
      <CloseBody key={chosen} periodId={Number(chosen)} onClose={onClose} />
    </DialogContent>
  );
}

/** Reopen the chosen period and every closed one after it. */
export function ReopenPeriodDialog({ periods, onClose }: { periods: Period[]; onClose: () => void }) {
  const { t, locale } = useI18n();
  const reopen = useReopenPeriod();
  const [chosen, setChosen] = React.useState(String(periods[periods.length - 1].id));
  const [reason, setReason] = React.useState("");
  const [reasonError, setReasonError] = React.useState("");
  const [formError, setFormError] = React.useState<FormError | null>(null);
  const affected = periods.slice(periods.findIndex((p) => String(p.id) === chosen));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!reason.trim()) {
      setReasonError(t("entry.errReason"));
      return;
    }
    reopen.mutateAsync({ id: Number(chosen), reason: reason.trim() }).then(
      (changed) => {
        toast.success(t("closing.reopened", { range: rangeText(changed.periods, locale) }));
        onClose();
      },
      (error) => setFormError(errorOf(t, error)),
    );
  };
  return (
    <DialogContent title={t("closing.reopenTitle")} description={t("closing.reopenLede")} className="w-[min(500px,94vw)]">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field id="reopen-from" label={t("closing.reopenFrom")}>
          <Select
            id="reopen-from"
            value={chosen}
            onChange={setChosen}
            options={[...periods].reverse().map((p) => ({ value: String(p.id), label: monthOf(p, locale) }))}
          />
        </Field>
        <Field id="reopen-reason" label={t("entry.reason")} error={reasonError}>
          <input
            id="reopen-reason"
            autoComplete="off"
            maxLength={300}
            aria-invalid={!!reasonError}
            aria-describedby={reasonError ? "reopen-reason-note" : undefined}
            className={passwordFieldClass}
            value={reason}
            onChange={(e) => {
              setReason(e.currentTarget.value);
              setReasonError("");
            }}
          />
        </Field>
        <p className="text-[13px] font-medium">{t("closing.willReopen", { n: affected.length, range: rangeText(affected, locale) })}</p>
        <FormAlert error={formError} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("gl.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={reopen.isPending}>
            {reopen.isPending ? t("gl.saving") : t("closing.reopen")}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}
