"use client";

import * as React from "react";
import Link from "next/link";
import { Circle, CircleAlert, CircleCheck, Lock, TriangleAlert, type LucideIcon } from "lucide-react";
import { toast } from "sonner";

import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Select } from "@/components/ui/select";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import type { CloseCheck, FiscalYear } from "@/lib/api/schemas/gl";
import { isAdmin } from "@/lib/auth/permissions";
import { businessToday } from "@/lib/business-date";
import { formatDocDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useCloseCheck, useClosePeriod, useFiscalYears } from "@/lib/query/gl";
import { cn } from "@/lib/utils";
import { MoneyAccounts, useMoneyLeft } from "../money-left";
import { errorOf, Field, FormAlert, type FormError } from "../parts";
import { closablePeriods, inOrder, monthOf, rangeText, type Period } from "../periods";
import { CARD } from "../reports/report-parts";
import { forgetTicks, HAND_STEPS, useTicks, type HandStep } from "./ticks";

type StepState = "done" | "problem" | "warning" | "todo";

const LOOK: Record<StepState, { icon: LucideIcon; color: string }> = {
  done: { icon: CircleCheck, color: "text-[var(--success)]" },
  problem: { icon: CircleAlert, color: "text-[var(--danger)]" },
  warning: { icon: TriangleAlert, color: "text-[var(--warning)]" },
  todo: { icon: Circle, color: "text-[var(--muted)]" },
};
const LINK = "w-fit text-[13px] font-medium text-[var(--accent)] hover:underline";

function Step({ n, title, why, state, children }: { n: number; title: string; why: string; state: StepState; children?: React.ReactNode }) {
  const { t } = useI18n();
  const { icon: Icon, color } = LOOK[state];
  return (
    <li className={cn(CARD, "flex gap-3 p-4")}>
      <Icon aria-hidden className={cn("mt-[2px] h-5 w-5 flex-none", color)} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <h3 className="text-[14px] font-semibold">
              {n}. {title}
            </h3>
            <span className={cn("text-[12.5px] font-medium", color)}>{t(`monthEnd.state_${state}`)}</span>
          </div>
          <p className="text-[12.5px] text-[var(--muted)]">{why}</p>
        </div>
        {children}
      </div>
    </li>
  );
}

function StepList({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  const id = React.useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <div>
        <h2 id={id} className="text-[15px] font-semibold">
          {title}
        </h2>
        {hint ? <p className="text-[12.5px] text-[var(--muted)]">{hint}</p> : null}
      </div>
      <ol className="flex flex-col gap-2">{children}</ol>
    </section>
  );
}

/** What the ledger can tell by itself; the server refuses to close while there is a problem. */
function CheckedBySystem({ check }: { check: CloseCheck }) {
  const { t } = useI18n();
  const warned = (code: CloseCheck["warnings"][number]["code"]) => check.warnings.find((warning) => warning.code === code);
  const off = warned("POSTING_OFF");
  const opening = warned("NO_OPENING_BALANCES");
  const cost = warned("COST_MISSING");
  return (
    <StepList title={t("monthEnd.autoHead")}>
      <Step n={1} title={t("monthEnd.docsTitle")} why={t("monthEnd.docsWhy")} state={check.problems.length ? "problem" : off ? "warning" : "done"}>
        {check.problems.map((problem) => (
          <p key={problem.code} className="text-[13px] text-[var(--danger)]">
            {t(`closing.problem_${problem.code}`, { n: problem.count })}
          </p>
        ))}
        {check.problems.some((problem) => problem.code !== "NOT_ENDED") ? (
          <Link href="/journal?tab=waiting" className={LINK}>
            {t("closing.goToJournal")}
          </Link>
        ) : null}
        {off ? (
          <>
            <p className="text-[13px] text-[var(--warning)]">{t("closing.warning_POSTING_OFF")}</p>
            <Link href="/accounting-setup?tab=posting" className={LINK}>
              {t("posting.goToSetup")}
            </Link>
          </>
        ) : null}
      </Step>
      <Step n={2} title={t("monthEnd.openingTitle")} why={t("monthEnd.openingWhy")} state={opening ? "warning" : "done"}>
        {opening ? (
          <Link href="/accounting-setup?tab=opening" className={LINK}>
            {t("glReports.goToOpening")}
          </Link>
        ) : null}
      </Step>
      <Step n={3} title={t("monthEnd.costTitle")} why={t("monthEnd.costWhy")} state={cost ? "warning" : "done"}>
        {cost ? (
          <>
            <p className="text-[13px] text-[var(--warning)]">{t("closing.warning_COST_MISSING", { n: cost.count })}</p>
            <Link href="/journal?tab=cost" className={LINK}>
              {t("monthEnd.toCost")}
            </Link>
          </>
        ) : null}
      </Step>
    </StepList>
  );
}

function MoneyAtEnd({ day }: { day: string }) {
  const { t } = useI18n();
  const { queries, accounts } = useMoneyLeft(day);
  const failed = queries.filter((query) => query.error);
  if (failed.length > 0) return <ErrorState compact error={failed[0].error} onRetry={() => failed.forEach((query) => void query.refetch())} />;
  if (queries.some((query) => query.isLoading)) return <LoadingState className="p-0" />;
  return accounts.length > 0 ? (
    <div className="max-w-[420px]">
      <MoneyAccounts accounts={accounts} />
    </div>
  ) : (
    <p className="text-[13px]">
      {t("ownerSummary.moneyNone")}{" "}
      <Link href="/money" className={LINK}>
        {t("ownerSummary.moneySetup")}
      </Link>
    </p>
  );
}

function CheckedByHand({ period, ticked, onToggle }: { period: Period; ticked: HandStep[]; onToggle: (step: HandStep) => void }) {
  const { t, locale } = useI18n();
  const report = (tab: string) => `/accounting-reports?tab=${tab}&from=${period.start_date}&to=${period.end_date}`;
  const links: Record<HandStep, [href: string, text: string][]> = {
    money: [["/money", t("money.formTitle")]],
    bank: [["/bank", t("nav.bank")]],
    profit: [[report("profit"), t("ownerSummary.profitLink")]],
    tax: [[report("vat"), t("glReports.tabVat")], [report("wht"), t("glReports.tabWht")]],
    pack: [["/accounting-pack", t("nav.accountingPack")]],
  };
  return (
    <StepList title={t("monthEnd.yourHead")} hint={t("monthEnd.yourHint", { done: ticked.length, all: HAND_STEPS.length })}>
      {HAND_STEPS.map((step, i) => {
        const title = t(`monthEnd.${step}Title`);
        const done = ticked.includes(step);
        return (
          <Step key={step} n={i + 4} title={title} why={t(`monthEnd.${step}Why`, { date: formatDocDate(period.end_date, locale) })} state={done ? "done" : "todo"}>
            {step === "bank" ? <MoneyAtEnd day={period.end_date} /> : null}
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <span className="flex flex-wrap gap-x-4 gap-y-1">
                {links[step].map(([href, text]) => (
                  <Link key={href} href={href} className={LINK}>
                    {text}
                  </Link>
                ))}
              </span>
              <label className="inline-flex min-h-8 cursor-pointer items-center gap-2 text-[13px]">
                <input type="checkbox" className="h-4 w-4" aria-label={t("monthEnd.tickOf", { step: title })} checked={done} onChange={() => onToggle(step)} />
                {t("monthEnd.ticked")}
              </label>
            </div>
          </Step>
        );
      })}
    </StepList>
  );
}

function Checklist({ period }: { period: Period }) {
  const { t, locale } = useI18n();
  const check = useCloseCheck(period.id);
  const close = useClosePeriod();
  const { ticked, toggle } = useTicks(period.id);
  const [formError, setFormError] = React.useState<FormError | null>(null);
  if (check.isLoading) return <LoadingState />;
  if (!check.data) return <ErrorState error={check.error} onRetry={() => void check.refetch()} />;

  const { periods, problems } = check.data;
  const left = HAND_STEPS.length - ticked.length;
  const confirm = () => {
    setFormError(null);
    close.mutateAsync(period.id).then(
      (closed) => {
        forgetTicks(closed.periods.map((p) => p.id));
        toast.success(t("closing.closed", { range: rangeText(closed.periods, locale) }));
      },
      (error) => {
        setFormError(errorOf(t, error));
        void check.refetch();
      },
    );
  };
  return (
    <>
      <CheckedBySystem check={check.data} />
      <CheckedByHand period={period} ticked={ticked} onToggle={toggle} />
      <section aria-labelledby="month-end-close" className={cn(CARD, "flex flex-col gap-3 p-4")}>
        <div>
          <h2 id="month-end-close" className="text-[15px] font-semibold">
            {t("closing.closeTitle")}
          </h2>
          <p className="text-[12.5px] text-[var(--muted)]">{t("closing.closeLede")}</p>
        </div>
        <p className="text-[13px] font-medium">{t("closing.willClose", { n: periods.length, range: rangeText(periods, locale) })}</p>
        {problems.length > 0 ? (
          <p className="text-[13px] text-[var(--danger)]">{t("monthEnd.fixFirst")}</p>
        ) : left > 0 ? (
          <p className="text-[13px] text-[var(--warning)]">{t("monthEnd.notTicked", { n: left })}</p>
        ) : null}
        <FormAlert error={formError} />
        <Button variant="primary" className="self-start" disabled={problems.length > 0 || close.isPending} onClick={confirm}>
          <Lock aria-hidden className="h-4 w-4" />
          {close.isPending ? t("gl.saving") : t("closing.close")}
        </Button>
        <p className="text-[12.5px] text-[var(--muted)]">
          {t("monthEnd.canReopen")}{" "}
          <Link href="/accounting-setup?tab=years" className="underline">
            {t("gl.tabYears")}
          </Link>
        </p>
      </section>
    </>
  );
}

function NothingToClose({ years }: { years: FiscalYear[] }) {
  const { t, locale } = useI18n();
  const next = inOrder(years).find((period) => period.status === "OPEN");
  return (
    <EmptyState
      title={t(years.length > 0 ? "monthEnd.noneTitle" : "monthEnd.noYearTitle")}
      message={
        next
          ? t("monthEnd.noneBody", { month: monthOf(next, locale), date: formatDocDate(next.end_date, locale) })
          : t(years.length > 0 ? "monthEnd.allClosedBody" : "monthEnd.noYearBody")
      }
      action={
        <Button asChild variant="secondary">
          <Link href="/accounting-setup?tab=years">{t("gl.tabYears")}</Link>
        </Button>
      }
    />
  );
}

function Loaded() {
  const { t, locale } = useI18n();
  const years = useFiscalYears();
  const [chosen, setChosen] = React.useState("");
  if (years.isLoading) return <LoadingState />;
  if (!years.data) return <ErrorState error={years.error} onRetry={() => void years.refetch()} />;
  const open = closablePeriods(years.data, businessToday());
  if (open.length === 0) return <NothingToClose years={years.data} />;
  const period = open.find((p) => String(p.id) === chosen) ?? open[0]; // once closed, the next one
  return (
    <div className="flex max-w-[860px] flex-col gap-5">
      <div className="max-w-[320px]">
        <Field id="month-end-until" label={t("closing.closeUntil")}>
          <Select
            id="month-end-until"
            value={String(period.id)}
            onChange={setChosen}
            options={open.map((p) => ({ value: String(p.id), label: monthOf(p, locale) }))}
          />
        </Field>
      </div>
      <Checklist key={period.id} period={period} />
    </div>
  );
}

/** Closing a month as a list of steps: what the system checks, what a person checks, then the button (Admin only). */
export function MonthEndView() {
  const { t } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("monthEnd.title")} subtitle={admin ? t("monthEnd.subtitle") : undefined} />
      {admin ? <Loaded /> : <EmptyState title={t("gl.adminsOnlyTitle")} message={t("monthEnd.adminsOnlyBody")} />}
    </div>
  );
}
