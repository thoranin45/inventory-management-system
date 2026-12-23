"use client";

import * as React from "react";
import Link from "next/link";
import { CircleAlert, Download, FileUp, RotateCcw } from "lucide-react";

import { useSession } from "@/components/session-provider";
import { Button, buttonVariants } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { ReviewCell, ReviewSheet } from "@/components/ui/review-sheet";
import { ScrollRegion } from "@/components/ui/scroll-region";
import { Banner, EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import { isApiError } from "@/lib/api/errors";
import {
  IMPORT_DESTINATION,
  IMPORT_KINDS,
  summaryNumber,
  summaryStrings,
  summaryText,
  type ImportColumn,
  type ImportKind,
  type ImportPreview,
  type ImportRow,
} from "@/lib/api/schemas/imports";
import { isAdmin } from "@/lib/auth/permissions";
import { formatCount, formatMoney } from "@/lib/format";
import { newId } from "@/lib/idempotent-draft";
import { useI18n } from "@/lib/i18n/client";
import { useCommitImport, usePreviewImport } from "@/lib/query/imports";
import { useReportExport } from "@/lib/query/reports";
import { cn } from "@/lib/utils";

import { KIND_HINT, KIND_LABEL, KIND_VIEW, columnLabel, problemText, rowCellText, shownColumns } from "./import-copy";

const XLSX_ACCEPT = ".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const SECTION = "flex flex-col gap-3 rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-4";
const STEP_TITLE = "text-[14px] font-semibold";

/**
 * Excel import (Admin only). Pick a type, download its template, choose the filled-in file:
 * the server checks every row and saves nothing. Import is offered only when every row is
 * ready, behind a review step; the server checks the file again and saves all rows or none.
 * One Idempotency-Key per chosen file, so a retry never imports twice.
 */
export function ImportView() {
  const { t } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const [kind, setKind] = React.useState<ImportKind>("products");
  const [file, setFile] = React.useState<File | null>(null);
  const [requestKey, setRequestKey] = React.useState("");
  const [onlyProblems, setOnlyProblems] = React.useState(true);
  const [reviewOpen, setReviewOpen] = React.useState(false);
  const [conflict, setConflict] = React.useState(false);
  const preview = usePreviewImport();
  const commit = useCommitImport();
  const exporter = useReportExport();
  const importButtonRef = React.useRef<HTMLButtonElement>(null);

  if (!admin) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("imports.title")} />
        <EmptyState title={t("imports.adminsOnlyTitle")} message={t("imports.adminsOnlyBody")} />
      </div>
    );
  }

  const check = (chosen: File, forKind: ImportKind) => {
    commit.reset();
    preview.mutate({ kind: forKind, file: chosen });
  };

  const chooseKind = (next: ImportKind) => {
    if (next === kind || preview.isPending || commit.isPending) return;
    setKind(next);
    setFile(null);
    setConflict(false);
    preview.reset();
    commit.reset();
  };

  const onFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const chosen = event.currentTarget.files?.[0];
    // Clear the input so choosing the same (edited) file again still fires a change.
    event.currentTarget.value = "";
    if (!chosen) return;
    setFile(chosen);
    setRequestKey(`imp-${newId()}`);
    setConflict(false);
    setOnlyProblems(true);
    check(chosen, kind);
  };

  const confirm = () => {
    if (!file) return;
    commit.mutate(
      { kind, file, idempotencyKey: requestKey },
      {
        onSuccess: () => setReviewOpen(false),
        onError: (error) => {
          if (isApiError(error) && (error.kind === "conflict" || error.kind === "validation")) {
            // The rows changed since the check (or the file did): nothing was saved. Show why.
            setReviewOpen(false);
            setConflict(true);
            setRequestKey(`imp-${newId()}`);
            check(file, kind);
          }
        },
      },
    );
  };

  const startOver = () => {
    setFile(null);
    setConflict(false);
    preview.reset();
    commit.reset();
  };

  const data = preview.data && preview.data.kind === kind ? preview.data : undefined;
  const result = commit.data;
  const busy = preview.isPending || commit.isPending;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("imports.title")} subtitle={t("imports.subtitle")} />

      <section className={SECTION} aria-labelledby="import-step-kind">
        <h2 id="import-step-kind" className={STEP_TITLE}>{t("imports.stepKind")}</h2>
        <div role="radiogroup" aria-labelledby="import-step-kind" className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {IMPORT_KINDS.map((k) => (
            <label
              key={k}
              className={cn(
                "flex cursor-pointer items-start gap-3 rounded-[var(--r-sm)] border p-3 text-[13px] transition-colors focus-within:outline-2 focus-within:outline-[var(--focus)]",
                k === kind
                  ? "border-[var(--accent)] bg-[var(--accent-subtle)]"
                  : "border-[var(--border)] hover:border-[var(--border-strong)]",
                busy && "cursor-not-allowed opacity-60",
              )}
            >
              <input
                type="radio"
                name="import-kind"
                value={k}
                checked={k === kind}
                disabled={busy}
                onChange={() => chooseKind(k)}
                className="mt-[3px] h-4 w-4 flex-none accent-[var(--accent)]"
              />
              <span className="flex min-w-0 flex-col gap-1">
                <span className="font-semibold">{t(KIND_LABEL[k])}</span>
                <span className="text-[12px] text-[var(--muted)]">{t(KIND_HINT[k])}</span>
              </span>
            </label>
          ))}
        </div>
      </section>

      <section className={SECTION} aria-labelledby="import-step-template">
        <h2 id="import-step-template" className={STEP_TITLE}>{t("imports.stepTemplate")}</h2>
        <p className="text-[13px] text-[var(--muted)]">{t("imports.templateLede")}</p>
        <div>
          <Button
            variant="secondary"
            disabled={exporter.running}
            onClick={() => void exporter.run(`/api/bff/imports/${kind}/template`)}
          >
            <Download aria-hidden className="h-4 w-4" />
            {t("imports.downloadTemplate")} · {t(KIND_LABEL[kind])}
          </Button>
        </div>
      </section>

      <section className={SECTION} aria-labelledby="import-step-file">
        <h2 id="import-step-file" className={STEP_TITLE}>{t("imports.stepFile")}</h2>
        <div className="flex flex-wrap items-center gap-3">
          <label
            className={cn(
              buttonVariants({ variant: file ? "secondary" : "primary" }),
              "focus-within:outline-2 focus-within:outline-[var(--focus)] focus-within:outline-offset-2",
              busy && "pointer-events-none opacity-40",
            )}
          >
            <FileUp aria-hidden className="h-4 w-4" />
            {file ? t("imports.chooseAnother") : t("imports.chooseFile")}
            <input type="file" accept={XLSX_ACCEPT} className="sr-only" disabled={busy} onChange={onFile} />
          </label>
          {file ? (
            <span className="min-w-0 break-all text-[13px] font-medium">{file.name}</span>
          ) : (
            <span className="text-[12px] text-[var(--muted)]">{t("imports.fileHint")}</span>
          )}
          {file && !busy && !result ? (
            <Button variant="ghost" size="sm" onClick={() => check(file, kind)}>
              <RotateCcw aria-hidden className="h-3.5 w-3.5" />
              {t("imports.checkAgain")}
            </Button>
          ) : null}
        </div>
      </section>

      {conflict ? <Banner tone="warning" title={t("imports.conflict")} /> : null}

      {result ? (
        <ResultBanner kind={result.kind} created={result.created} reference={result.import_ref}
          replayed={result.replayed} onAgain={startOver} />
      ) : preview.isPending ? (
        <LoadingState label={t("imports.checking")} />
      ) : preview.isError ? (
        <ErrorState error={preview.error} onRetry={file ? () => check(file, kind) : undefined} />
      ) : data && file ? (
        <PreviewPanel
          data={data}
          fileName={file.name}
          onlyProblems={onlyProblems}
          setOnlyProblems={setOnlyProblems}
          importButtonRef={importButtonRef}
          onImport={() => {
            commit.reset();
            setReviewOpen(true);
          }}
        />
      ) : null}

      {data && file ? (
        <ReviewSheet
          open={reviewOpen}
          onOpenChange={setReviewOpen}
          title={t("imports.reviewTitle", { count: formatCount(data.total_rows) })}
          description={t("imports.reviewLede")}
          confirmLabel={t("imports.confirm")}
          onConfirm={confirm}
          pending={commit.isPending}
          returnFocusRef={importButtonRef}
          error={commit.isError && !isConflict(commit.error) ? (
            <Banner tone="danger" title={t("imports.commitFailed")}>
              {isApiError(commit.error) ? commit.error.userMessage : null}
            </Banner>
          ) : null}
        >
          <div className="grid gap-2 sm:grid-cols-3">
            <ReviewCell label={t("imports.reviewKind")}>{t(KIND_LABEL[kind])}</ReviewCell>
            <ReviewCell label={t("imports.reviewRows")}>{formatCount(data.total_rows)}</ReviewCell>
            <ReviewCell label={t("imports.reviewFile")} className="sm:col-span-1">
              <span className="break-all">{file.name}</span>
            </ReviewCell>
          </div>
          <SummaryLines data={data} />
          {kind === "opening_stock" ? (
            <Banner tone="info" title={t("imports.reviewOpeningNote")} />
          ) : kind === "products" ? (
            <Banner tone="info" title={t("imports.reviewProductsNote")} />
          ) : null}
        </ReviewSheet>
      ) : null}
    </div>
  );
}

function isConflict(error: unknown): boolean {
  return isApiError(error) && (error.kind === "conflict" || error.kind === "validation");
}

function SummaryLines({ data }: { data: ImportPreview }) {
  const { t } = useI18n();
  const lines: string[] = [];
  if (data.kind === "products") {
    for (const [key, text] of [
      ["new_categories", "imports.newCategories"],
      ["new_units", "imports.newUnits"],
      ["new_brands", "imports.newBrands"],
    ] as const) {
      const names = summaryStrings(data.summary, key);
      if (names.length) lines.push(t(text, { names: names.join(", ") }));
    }
    const lots = summaryNumber(data.summary, "lot_tracked");
    if (lots) lines.push(t("imports.lotTracked", { count: formatCount(lots) }));
    const bigger = summaryNumber(data.summary, "with_bigger_units");
    if (bigger) lines.push(t("imports.withBiggerUnits", { count: formatCount(bigger) }));
  } else if (data.kind === "customers") {
    lines.push(t("imports.customerTypes", {
      companies: formatCount(summaryNumber(data.summary, "companies")),
      individuals: formatCount(summaryNumber(data.summary, "individuals")),
    }));
  } else if (data.kind === "opening_stock") {
    lines.push(t("imports.openingSummary", {
      products: formatCount(summaryNumber(data.summary, "products")),
      lots: formatCount(summaryNumber(data.summary, "lots")),
      value: formatMoney(summaryText(data.summary, "total_value") ?? "0"),
    }));
  }
  if (!lines.length) return null;
  return (
    <ul className="flex flex-col gap-1 text-[13px]">
      {lines.map((line) => <li key={line}>{line}</li>)}
    </ul>
  );
}

function PreviewPanel({
  data,
  fileName,
  onlyProblems,
  setOnlyProblems,
  importButtonRef,
  onImport,
}: {
  data: ImportPreview;
  fileName: string;
  onlyProblems: boolean;
  setOnlyProblems: (value: boolean) => void;
  importButtonRef: React.RefObject<HTMLButtonElement | null>;
  onImport: () => void;
}) {
  const { t, locale } = useI18n();
  if (data.file_problem) {
    return (
      <Banner tone="danger" title={t("imports.fileProblem")}>
        {problemText(t, data.file_problem, data.columns, locale)}
      </Banner>
    );
  }
  const hasProblems = data.error_rows > 0;
  const rows = hasProblems && onlyProblems ? data.rows.filter((r) => !r.ok) : data.rows;
  const columns = shownColumns(data.columns, rows);
  return (
    <section className="flex flex-col gap-3" aria-label={t("imports.tableCaption", { file: fileName })}>
      {hasProblems ? (
        <Banner tone="danger" title={t("imports.someBad", {
          bad: formatCount(data.error_rows), count: formatCount(data.total_rows),
        })}>
          {t("imports.someBadBody")}
        </Banner>
      ) : (
        <Banner tone="good" title={t("imports.allReady", { count: formatCount(data.total_rows) })}>
          <SummaryLines data={data} />
        </Banner>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <dl className="flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
          <Stat label={t("imports.statRows")} value={data.total_rows} />
          <Stat label={t("imports.statOk")} value={data.ok_rows} />
          <Stat label={t("imports.statBad")} value={data.error_rows} danger={hasProblems} />
        </dl>
        <div className="flex flex-wrap items-center gap-3">
          {hasProblems ? (
            <label className="flex items-center gap-2 text-[13px]">
              <input type="checkbox" className="h-4 w-4 accent-[var(--accent)]" checked={onlyProblems}
                onChange={(e) => setOnlyProblems(e.currentTarget.checked)} />
              {t("imports.onlyProblems")}
            </label>
          ) : null}
          <Button ref={importButtonRef} variant="primary" disabled={!data.can_import} onClick={onImport}>
            {t("imports.importButton", { count: formatCount(data.total_rows) })}
          </Button>
        </div>
      </div>

      {/* Phone: one card per row, problems first in each card. */}
      <ul className="flex flex-col gap-2 md:hidden">
        {rows.map((row) => (
          <li key={row.row} className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-3 text-[13px]">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">{t("imports.rowLabel", { row: row.row })}</span>
              <RowStatus row={row} />
            </div>
            <ProblemList row={row} columns={data.columns} />
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              {columns.map((c) => (
                <React.Fragment key={c.key}>
                  <dt className="text-[var(--muted)]">{locale === "th" ? c.th : c.en}</dt>
                  <dd className="min-w-0 break-words">{rowCellText(t, c, row, locale)}</dd>
                </React.Fragment>
              ))}
            </dl>
          </li>
        ))}
      </ul>

      <ScrollRegion label={t("imports.tableCaption", { file: fileName })}
        className="hidden max-h-[60vh] overflow-auto rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] md:block">
        <table className="w-full border-collapse text-[13px]">
          <caption className="sr-only">{t("imports.tableCaption", { file: fileName })}</caption>
          <thead className="sticky top-0 z-[1] bg-[var(--surface)]">
            <tr className="border-b border-[var(--border)] text-left text-[12px] text-[var(--muted)]">
              <th scope="col" className="px-3 py-2 font-semibold">{t("imports.colRow")}</th>
              <th scope="col" className="px-3 py-2 font-semibold">{t("imports.colStatus")}</th>
              <th scope="col" className="min-w-[220px] px-3 py-2 font-semibold">{t("imports.colProblems")}</th>
              {columns.map((c) => (
                <th key={c.key} scope="col" className="whitespace-nowrap px-3 py-2 font-semibold">
                  {locale === "th" ? c.th : c.en}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const bad = new Set(row.problems.map((p) => p.column));
              return (
                <tr key={row.row} className="border-b border-[var(--border)] align-top last:border-b-0">
                  <th scope="row" className="px-3 py-2 text-left font-medium tabular-nums">{row.row}</th>
                  <td className="px-3 py-2"><RowStatus row={row} /></td>
                  <td className="px-3 py-2"><ProblemList row={row} columns={data.columns} /></td>
                  {columns.map((c) => {
                    const text = rowCellText(t, c, row, locale);
                    return (
                      <td key={c.key} className={cn(
                        "max-w-[260px] px-3 py-2 break-words",
                        text.length > 20 && "min-w-[200px]",
                        bad.has(c.key) && "bg-[var(--danger-subtle)] font-medium text-[var(--danger)]",
                      )}>
                        {text}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </ScrollRegion>
      {data.rows_truncated ? (
        <p className="text-[12px] text-[var(--muted)]">{t("imports.truncated", { errors: 500, ok: 100 })}</p>
      ) : null}
    </section>
  );
}

function Stat({ label, value, danger }: { label: string; value: number; danger?: boolean }) {
  return (
    <div className="flex items-baseline gap-2">
      <dt className="text-[var(--muted)]">{label}</dt>
      <dd className={cn("font-semibold tabular-nums", danger && "text-[var(--danger)]")}>{formatCount(value)}</dd>
    </div>
  );
}

function RowStatus({ row }: { row: ImportRow }) {
  const { t } = useI18n();
  return row.ok
    ? <StatusBadge tone="success" label={t("imports.rowOk")} />
    : <StatusBadge tone="danger" label={t("imports.rowBad")} />;
}

function ProblemList({ row, columns }: { row: ImportRow; columns: ImportColumn[] }) {
  const { t, locale } = useI18n();
  if (!row.problems.length) return null;
  return (
    <ul className="mt-1 flex flex-col gap-1">
      {row.problems.map((p, i) => (
        <li key={`${p.code}-${p.column}-${i}`} className="flex items-start gap-1.5 text-[var(--danger)]">
          <CircleAlert aria-hidden className="mt-[2px] h-3.5 w-3.5 flex-none" />
          <span>
            {p.column ? <span className="font-semibold">{columnLabel(columns, p.column, locale)}: </span> : null}
            {problemText(t, p, columns, locale)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function ResultBanner({ kind, created, reference, replayed, onAgain }: {
  kind: ImportKind; created: number; reference: string; replayed: boolean; onAgain: () => void;
}) {
  const { t } = useI18n();
  return (
    <Banner
      tone="good"
      title={replayed ? t("imports.doneReplayed") : t("imports.doneTitle", { count: formatCount(created) })}
      actions={
        <>
          <Link href={IMPORT_DESTINATION[kind]} className={buttonVariants({ variant: "primary", size: "sm" })}>
            {t(KIND_VIEW[kind])}
          </Link>
          <Button size="sm" variant="secondary" onClick={onAgain}>{t("imports.importAnother")}</Button>
        </>
      }
    >
      <span>
        {kind === "opening_stock"
          ? t("imports.doneOpeningBody", { ref: reference })
          : t("imports.doneBody", { ref: reference })}
      </span>
    </Banner>
  );
}
