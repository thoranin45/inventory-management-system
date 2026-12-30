"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, ShieldCheck } from "lucide-react";
import { toast } from "sonner";

import { useSession } from "@/components/session-provider";
import { errorText } from "@/components/invoices/doc-parts";
import { ActionError } from "@/components/orders/order-dialog-parts";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Select } from "@/components/ui/select";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import { isApiError } from "@/lib/api/errors";
import type { EmployeeKind, PayBasis, PayRunStatus } from "@/lib/api/schemas/payroll";
import { isAdmin } from "@/lib/auth/permissions";
import { addMonths, formatMonthTitle, isoParts, type Locale } from "@/lib/date-text";
import { useI18n, useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { useClaimPayAccess, usePayAccess } from "@/lib/query/payroll";
import type { Tone } from "@/lib/status";
import { cn } from "@/lib/utils";

/** "2027-01-01" → "มกราคม 2570" */
export function monthText(iso: string, locale: Locale): string {
  const { y, m } = isoParts(iso);
  return formatMonthTitle(y, m, locale);
}

/** What the server refuses with, in the user's language. A sentence that is not here is shown as sent. */
const REFUSED: [RegExp, MessageKey][] = [
  [/^The total has changed/, "payroll.errTotal"],
  [/^The pay run is [A-Z]+$/, "payroll.errState"],
  [/^The owner is already/, "payroll.errOwner"],
  [/^Someone with this ID number/, "payroll.errIdTaken"],
  [/^This user is already linked/, "payroll.errUserTaken"],
  [/^There is no rate for the month work starts/, "payroll.errRateStart"],
  [/^This is the rate of the month work starts/, "payroll.errRateFirst"],
  [/^A confirmed or paid pay run used the rate/, "payroll.errRateUsed"],
  [/would be paid nothing/, "payroll.errZero"],
  [/^The payment date can't be in the future/, "payroll.errFuture"],
  [/^The payment date can't be before/, "payroll.errEarly"],
  [/is already in another pay run/, "payroll.errTaken"],
  [/^Someone may see pay already/, "payroll.errClaimed"],
  [/the deductions are more than the pay/, "payroll.errMinus"],
  [/rates were checked/, "payroll.errUnchecked"],
  [/^Tax was worked out for another year/, "payroll.errTaxYear"],
  [/^There are no (social security|tax) rates/, "payroll.errNoRules"],
  [/^These are the first rates/, "payroll.errFirstRules"],
  [/isn't over yet; more may/, "payroll.errNotOver"],
  [/^Something is missing/, "payroll.formProblems"],
  [/doesn't work in this month/, "payroll.problem_NOT_WORKING"],
  [/has no pay rate for this month/, "payroll.problem_NO_RATE"],
];

export function usePayrollError() {
  const t = useT();
  return (error: unknown) => {
    const { message, requestId } = errorText(error, t("sales.somethingWrong"));
    const known = REFUSED.find(([pattern]) => pattern.test(message));
    return known ? { message: t(known[1]) } : { message, requestId };
  };
}

export function PayrollError({ error }: { error: unknown }) {
  const text = usePayrollError();
  return error ? <ActionError {...text(error)} /> : null;
}

const RUN_TONE: Record<PayRunStatus, Tone> = { DRAFT: "neutral", CONFIRMED: "info", PAID: "success", VOID: "danger" };

export function PayRunBadge({ status }: { status: PayRunStatus }) {
  const t = useT();
  return <StatusBadge tone={RUN_TONE[status]} label={t(`payroll.status_${status}`)} />;
}

export function OwnerBadge({ kind }: { kind: EmployeeKind }) {
  const t = useT();
  return kind === "OWNER" ? <StatusBadge tone="accent" label={t("payroll.kind_OWNER")} /> : null;
}

export const basisKey = (basis: PayBasis): MessageKey => `payroll.basis_${basis}`;

/** A month, as its first day. Newest first; `value` stays in the list even when it is outside. */
export function MonthSelect({ id, value, onChange, from, to, disabled }: {
  id: string;
  value: string;
  onChange: (month: string) => void;
  from: string;
  to: string;
  disabled?: boolean;
}) {
  const { locale } = useI18n();
  const months = new Set([value]);
  for (let month = to; month >= from; month = addMonths(month, -1)) months.add(month);
  return (
    <Select
      id={id}
      value={value}
      onChange={onChange}
      disabled={disabled}
      options={[...months].sort().reverse().map((month) => ({ value: month, label: monthText(month, locale) }))}
    />
  );
}

/** One white sheet of parts with a line between them, as the other document pages. */
export function Sheet({ children }: { children: React.ReactNode }) {
  return (
    <article className="@container flex min-w-0 flex-col overflow-clip rounded-[var(--r-lg)] border border-[var(--border)] bg-[var(--surface)] [&>*+*]:border-t [&>*+*]:border-[var(--border)]">
      {children}
    </article>
  );
}

export function SheetPart({ title, hint, action, children }: { title: string; hint?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-3 px-6 py-5 max-[559.98px]:px-4">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div>
          <h2 className="text-[15px] font-semibold">{title}</h2>
          {hint ? <p className="text-[12.5px] text-[var(--muted)]">{hint}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Labelled values beside each other; one without a value is left out. */
export function FactGrid({ facts }: { facts: { label: string; value: React.ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-x-6 gap-y-4">
      {facts.filter((f) => f.value !== null && f.value !== "").map((f) => (
        <div key={f.label} className="min-w-0">
          <dt className="text-[12px] text-[var(--muted)]">{f.label}</dt>
          <dd className="text-[13.5px] font-medium [overflow-wrap:anywhere]">{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

const cell = "border-b border-[var(--border)] py-[10px] pr-4 last:pr-0";
export const TH = `${cell} whitespace-nowrap text-left text-[12px] font-medium text-[var(--muted)]`;
export const TD = `${cell} align-top`;
export const NUM = `${TD} tnum whitespace-nowrap text-right`;

/** A plain table inside a sheet; on a narrow screen it scrolls by itself, never the page. */
export function SheetTable({ label, wide, small, children }: { label: string; wide?: boolean; small?: boolean; children: React.ReactNode }) {
  return (
    // focusable, so that the keyboard can scroll it too
    <div tabIndex={0} role="region" aria-label={label} className="overflow-x-auto rounded-[var(--r-sm)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]">
      <table className={cn("w-full border-separate border-spacing-0 text-[13px]", wide ? "min-w-[820px]" : small ? undefined : "min-w-[520px]")}>{children}</table>
    </div>
  );
}

export function WayBack({ href, list, here }: { href: string; list: string; here: string }) {
  const t = useT();
  return (
    <nav aria-label={t("shell.breadcrumb")} className="flex min-h-8 items-center gap-1 text-[13px]">
      <Link href={href} className="font-medium text-[var(--accent)] underline-offset-2 hover:underline">{list}</Link>
      <ChevronRight aria-hidden className="h-4 w-4 text-[var(--faint)]" />
      <span aria-current="page" className="text-[var(--muted)]">{here}</span>
    </nav>
  );
}

/** Whoever may not see pay reads why, and whom to ask. While nobody may, the first admin can take the right. */
export function PayrollGate({ title, children }: { title: string; children: React.ReactNode }) {
  const t = useT();
  const router = useRouter();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const access = usePayAccess(admin);
  const claim = useClaimPayAccess();
  const text = usePayrollError();
  if (access.data?.can_see_pay && admin) return children;

  const take = () =>
    claim.mutate(undefined, {
      onSuccess: () => {
        toast.success(t("payroll.claimed"));
        router.refresh(); // the session says it too (the Users page)
      },
      onError: (error) => {
        toast.error(text(error).message);
        void access.refetch();
      },
    });
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={title} />
      {!admin ? (
        <EmptyState title={t("payroll.adminsOnlyTitle")} message={t("payroll.adminsOnlyBody")} />
      ) : access.isError ? (
        <ErrorState error={access.error} onRetry={() => void access.refetch()} />
      ) : !access.data ? (
        <LoadingState label={t("payroll.loading")} />
      ) : access.data.can_claim ? (
        <EmptyState
          title={t("payroll.claimTitle")}
          message={t("payroll.claimBody")}
          action={
            <Button variant="primary" onClick={take} disabled={claim.isPending}>
              <ShieldCheck aria-hidden className="h-4 w-4" />
              {t("payroll.claimButton")}
            </Button>
          }
        />
      ) : (
        <EmptyState title={t("payroll.noAccessTitle")} message={t("payroll.noAccessBody", { names: access.data.holders.join(", ") })} />
      )}
    </div>
  );
}

/** One employee or pay run once it is here; one that was just removed stays until the page has closed. */
export function Opened<T>({ query, href, list, children }: {
  query: { data: T | undefined; isError: boolean; error: unknown; refetch: () => unknown };
  href: string;
  list: string;
  children: (data: T) => React.ReactNode;
}) {
  const t = useT();
  const [last, setLast] = React.useState(query.data);
  if (query.data !== undefined && query.data !== last) setLast(query.data);
  const data = query.data ?? last;
  if (data !== undefined) return children(data);
  return (
    <div className="flex flex-col gap-4">
      <Link href={href} className="self-start text-[13px] font-medium text-[var(--accent)] underline-offset-2 hover:underline">{list}</Link>
      {!query.isError ? (
        <LoadingState label={t("payroll.loading")} />
      ) : isApiError(query.error) && query.error.status === 404 ? (
        <EmptyState title={t("payroll.notFoundTitle")} message={t("payroll.notFoundBody")} />
      ) : (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      )}
    </div>
  );
}
