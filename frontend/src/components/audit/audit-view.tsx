"use client";

import * as React from "react";

import { PageHeader } from "@/components/ui/page-header";
import { SearchInput } from "@/components/ui/search-input";
import { Button } from "@/components/ui/button";
import { FilterStrip } from "@/components/ui/filter-strip";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { auditDetailText } from "@/lib/audit-detail";
import { localizeStatusCodes } from "@/lib/status";
import { localizeReasonCodes } from "@/lib/api/schemas/stock-adjustment-requests";
import { useSession } from "@/components/session-provider";
import { isAdmin } from "@/lib/auth/permissions";
import { useAuditLogs } from "@/lib/query/audit";
import type { AuditLog } from "@/lib/api/schemas/audit";
import { AUDIT_KINDS, auditActionText, auditEntityText, auditKind, type AuditKind } from "@/lib/audit-copy";
import { businessToday, formatDisplayDate } from "@/lib/business-date";
import { addDays, isoParts, weekday, WEEKDAYS_LONG } from "@/lib/date-text";
import { businessDayAndTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { cn } from "@/lib/utils";

const PAGE_LOCAL_CAP = 200;

/** dot colour + soft ring per kind (UI pack 3 board 8) */
const KIND_DOT: Record<AuditKind, string> = {
  make: "bg-[var(--accent)] shadow-[0_0_0_3px_var(--accent-subtle)]",
  issue: "bg-[var(--success)] shadow-[0_0_0_3px_var(--success-subtle)]",
  void: "bg-[var(--danger)] shadow-[0_0_0_3px_var(--danger-subtle)]",
  user: "bg-[var(--warning)] shadow-[0_0_0_3px_var(--warning-subtle)]",
};

/**
 * When a row happened, for the timeline. Rows the DB stamped with an instant
 * use the Bangkok business clock; older rows keep their stored wall clock,
 * labelled, never converted (zone unproven, P11 B1).
 */
function rowClock(row: AuditLog): { day: string; time: string; stored: boolean } | null {
  const stamped = businessDayAndTime(row.recorded_at_utc);
  if (stamped) return { ...stamped, stored: false };
  const naive = row.created_at;
  if (naive && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(naive)) {
    return { day: naive.slice(0, 10), time: naive.slice(11, 16), stored: true };
  }
  return null;
}

type Day = { key: string; rows: { row: AuditLog; time: string | null; stored: boolean }[] };

/** consecutive rows (already newest first) grouped by their day */
function groupByDay(rows: AuditLog[]): Day[] {
  const days: Day[] = [];
  for (const row of rows) {
    const clock = rowClock(row);
    const key = clock?.day ?? "";
    const last = days[days.length - 1];
    const item = { row, time: clock?.time ?? null, stored: clock?.stored ?? false };
    if (last && last.key === key) last.rows.push(item);
    else days.push({ key, rows: [item] });
  }
  return days;
}

function dayHeading(day: string, locale: "th" | "en", t: (k: MessageKey) => string, today: string): string {
  if (!day) return "—";
  const { y, m, d } = isoParts(day);
  const date = `${WEEKDAYS_LONG[locale][weekday(y, m, d)]} ${formatDisplayDate(day, locale)}`;
  if (day === today) return `${t("audit.today")} · ${date}`;
  if (day === addDays(today, -1)) return `${t("audit.yesterday")} · ${date}`;
  return date;
}

export function AuditView() {
  const { user } = useSession();
  const { t, locale } = useI18n();
  const admin = isAdmin(user.role);
  // Server-written descriptions are English and keep raw codes: statuses (UAT U12) and adjustment reasons (UI-QA-1).
  const describe = (text: string) => localizeReasonCodes(localizeStatusCodes(auditDetailText(text, locale), t), locale);
  const q = useAuditLogs(admin);
  const [search, setSearch] = React.useState("");
  const [kind, setKind] = React.useState<"all" | AuditKind>("all");
  const [showAll, setShowAll] = React.useState(false);

  if (!admin) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("audit.title")} subtitle={t("audit.adminsOnlySubtitle")} />
        <EmptyState
          title={t("audit.adminsOnlyTitle")}
          message={t("audit.adminsOnlyBody")}
        />
      </div>
    );
  }

  const all = q.data ?? [];
  const term = search.trim().toLowerCase();
  const matched = term
    ? all.filter((r) =>
        [
          r.username,
          r.action,
          r.table_name,
          auditActionText(t, r.action),
          auditEntityText(t, r.table_name),
          r.description,
          r.description ? describe(r.description) : null,
          String(r.record_id ?? ""),
        ]
          .some((v) => (v ?? "").toLowerCase().includes(term)),
      )
    : all;
  const counts = { make: 0, issue: 0, void: 0, user: 0 } as Record<AuditKind, number>;
  for (const r of matched) counts[auditKind(r.action)] += 1;
  const filtered = kind === "all" ? matched : matched.filter((r) => auditKind(r.action) === kind);
  const rows = showAll ? filtered : filtered.slice(0, PAGE_LOCAL_CAP);
  const days = groupByDay(rows);
  const today = businessToday();

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("audit.title")}
        subtitle={
          q.data
            ? t("audit.subtitle", { n: all.length })
            : t("common.loading")
        }
      />

      <div className="flex flex-wrap items-center gap-3">
        <SearchInput
          value={search}
          onCommit={setSearch}
          placeholder={t("audit.searchPlaceholder")}
          ariaLabel={t("audit.searchLabel")}
          className="max-w-[340px]"
        />
        <FilterStrip
          ariaLabel={t("audit.kindFilter")}
          value={kind}
          onChange={(k) => {
            setKind(k as "all" | AuditKind);
            setShowAll(false);
          }}
          options={[
            { key: "all", label: t("audit.kind_all"), count: matched.length },
            ...AUDIT_KINDS.map((k) => ({ key: k, label: t(`audit.kind_${k}` as MessageKey), count: counts[k] })),
          ]}
        />
      </div>

      {q.isLoading ? (
        <LoadingState label={t("pages.loadingAudit")} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : filtered.length === 0 ? (
        <EmptyState message={term ? t("audit.noMatch", { term: search }) : t("audit.empty")} />
      ) : (
        <>
          <div
            key={kind}
            className={cn(
              "wc-view-in flex flex-col rounded-[var(--r-lg)] border border-[var(--border)] bg-[var(--surface)] py-[6px] transition-opacity",
              q.isFetching && "opacity-70",
            )}
          >
            {days.map((day) => {
              const heading = dayHeading(day.key, locale, t, today);
              return (
                <section key={day.key || "unknown"} aria-label={heading} data-testid="audit-day">
                  <h2 className="flex items-baseline gap-2 px-5 pb-[6px] pt-3 text-[12px] font-bold text-[var(--muted)]">
                    {heading}
                    <span className="font-normal text-[var(--faint)]">{t("audit.dayCount", { n: day.rows.length })}</span>
                  </h2>
                  <ol>
                    {day.rows.map(({ row: r, time, stored }) => {
                      const k = auditKind(r.action);
                      return (
                        <li key={r.id} data-kind={k} className="flex items-start gap-[14px] px-5 py-[10px]">
                          <span
                            className="mono w-[44px] flex-none whitespace-nowrap pt-[2px] text-[12px] text-[var(--muted)]"
                            title={stored ? t("adjust.storedTimeTitle") : undefined}
                          >
                            {time ?? "—"}
                          </span>
                          <span aria-hidden className="flex flex-none flex-col items-center self-stretch">
                            <span className={cn("mt-[5px] h-[10px] w-[10px] rounded-full", KIND_DOT[k])} />
                            <span className="mt-1 w-[2px] flex-1 bg-[var(--surface-sunken)]" />
                          </span>
                          <div className="flex min-w-0 flex-1 flex-col gap-1">
                            <span className="text-[13.5px] leading-[1.5]">
                              <b className="font-semibold">{r.username ?? "—"}</b> {auditActionText(t, r.action)}
                              {r.record_id != null ? (
                                <span className="mono ml-[6px] rounded-[4px] bg-[var(--surface-sunken)] px-[6px] py-[1px] text-[12px]">
                                  #{r.record_id}
                                </span>
                              ) : null}
                              {stored ? <span className="ml-2 text-[11.5px] text-[var(--warning)]">{t("adjust.storedTime")}</span> : null}
                            </span>
                            {r.description ? (
                              <span className="break-words text-[12.5px] text-[var(--muted)]">{describe(r.description)}</span>
                            ) : null}
                          </div>
                          <span className="flex-none rounded-full bg-[var(--surface-sunken)] px-2 py-[2px] text-[11.5px] text-[var(--muted)]">
                            {auditEntityText(t, r.table_name)}
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                </section>
              );
            })}
          </div>
          {!showAll && filtered.length > PAGE_LOCAL_CAP ? (
            <Button variant="secondary" className="self-start" onClick={() => setShowAll(true)}>
              {t("audit.showAll", { n: filtered.length })}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
