"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { FileUp, Landmark, SlidersHorizontal, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { ConfirmDelete, FormAlert } from "@/components/gl/parts";
import { useSession } from "@/components/session-provider";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { PageHeader } from "@/components/ui/page-header";
import { ScrollRegion } from "@/components/ui/scroll-region";
import { Select } from "@/components/ui/select";
import { Banner, EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import type { BankAccount, BankStatement, StatementLayout, StatementPreview, StatementResult } from "@/lib/api/schemas/bank";
import { isAdmin } from "@/lib/auth/permissions";
import { formatBusinessDateTime, formatCount, formatDocDate, formatMoney } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useBankAccounts, useBankStatements, useImportStatement, usePreviewStatement, useRemoveStatement } from "@/lib/query/bank";
import { cn } from "@/lib/utils";
import { BankAccountDialog } from "./account-dialog";
import { bankError, fileProblemText, rowProblemText, shortClock } from "./bank-copy";
import { completeLayout, EMPTY_LAYOUT, LayoutForm, type LayoutDraft } from "./layout-form";

const ACCEPT = ".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const SECTION = "flex flex-col gap-3 rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-4";
const CELL = "px-3 py-2 align-top";

function RowList({ rows, total }: { rows: { row: number; text: string }[]; total: number }) {
  const { t } = useI18n();
  return (
    <ul className="mt-1 flex flex-col gap-1 text-[12.5px]">
      {rows.map((r) => (
        <li key={r.row} className="[overflow-wrap:anywhere]">
          {t("imports.rowLabel", { row: r.row })}: {r.text}
        </li>
      ))}
      {total > rows.length ? <li>{t("bank.moreRows", { n: total - rows.length })}</li> : null}
    </ul>
  );
}

function Sample({ result }: { result: StatementResult }) {
  const { t, locale } = useI18n();
  return (
    <ScrollRegion label={t("bank.sample")} className="overflow-auto rounded-[var(--r-md)] border border-[var(--border)]">
      <table className="w-full border-collapse text-[13px]">
        <caption className="sr-only">{t("bank.sample")}</caption>
        <thead>
          <tr className="border-b border-[var(--border)] text-left text-[12px] text-[var(--muted)]">
            <th scope="col" className={cn(CELL, "font-semibold")}>{t("posting.colDate")}</th>
            <th scope="col" className={cn(CELL, "font-semibold")}>{t("bank.colDescription")}</th>
            <th scope="col" className={cn(CELL, "text-right font-semibold")}>{t("bank.moneyIn")}</th>
            <th scope="col" className={cn(CELL, "text-right font-semibold")}>{t("bank.moneyOut")}</th>
            <th scope="col" className={cn(CELL, "text-right font-semibold")}>{t("bank.col_balance")}</th>
          </tr>
        </thead>
        <tbody>
          {result.sample.map((r) => (
            <tr key={r.row} className="border-b border-[var(--border)] last:border-b-0">
              <td className={cn(CELL, "mono whitespace-nowrap")}>
                {formatDocDate(r.day, locale)} {shortClock(r.clock)}
              </td>
              <td className={cn(CELL, "min-w-[200px] [overflow-wrap:anywhere]")}>{r.description || t("bank.noDescription")}</td>
              <td className={cn(CELL, "tnum text-right text-[var(--success)]")}>{r.direction === "IN" ? formatMoney(r.amount, "") : ""}</td>
              <td className={cn(CELL, "tnum text-right")}>{r.direction === "OUT" ? formatMoney(r.amount, "") : ""}</td>
              <td className={cn(CELL, "tnum text-right text-[var(--muted)]")}>{r.balance === null ? "" : formatMoney(r.balance, "")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

/** What the import would do, and whether the columns look right. */
function Result({ result, checked, onChecked }: { result: StatementResult; checked: boolean; onChecked: (value: boolean) => void }) {
  const { t, locale } = useI18n();
  const balance = result.balance_check;
  const found = result.rows_new + result.rows_known > 0;
  return (
    <div className="flex flex-col gap-3">
      {result.problem_count > 0 ? (
        <Banner tone="danger" title={t("bank.problems", { n: result.problem_count })}>
          <p>{t("bank.problemsBody")}</p>
          <RowList rows={result.problems.map((p) => ({ row: p.row, text: `${rowProblemText(t, p.code)} (${p.text})` }))} total={result.problem_count} />
        </Banner>
      ) : !found ? (
        <Banner tone="danger" title={t("bank.nothingFound")}>{t("bank.nothingFoundBody")}</Banner>
      ) : balance === null ? (
        <Banner tone="info" title={t("bank.balanceUnknown")}>{t("bank.balanceUnknownBody")}</Banner>
      ) : balance.breaks > 0 ? (
        <Banner tone="warning" title={t("bank.balanceBroken", { n: balance.breaks, all: balance.checked })}>
          <p>{t("bank.balanceBrokenBody", { rows: balance.rows.join(", ") })}</p>
          <label className="mt-2 flex cursor-pointer items-center gap-2 font-medium">
            <input type="checkbox" className="h-4 w-4" checked={checked} onChange={(e) => onChecked(e.currentTarget.checked)} />
            {t("bank.balanceChecked")}
          </label>
        </Banner>
      ) : (
        <Banner tone="good" title={t("bank.balanceOk")} />
      )}
      {found ? (
        <>
          <dl className="grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2 xl:grid-cols-4">
            {[
              [t("bank.statNew"), t("bank.statNewValue", { n: formatCount(result.rows_new), known: formatCount(result.rows_known) })],
              [t("bank.moneyIn"), t("bank.statMoney", { n: formatCount(result.count_in), amount: formatMoney(result.total_in) })],
              [t("bank.moneyOut"), t("bank.statMoney", { n: formatCount(result.count_out), amount: formatMoney(result.total_out) })],
              [t("bank.statDates"), `${formatDocDate(result.first_date, locale)} – ${formatDocDate(result.last_date, locale)}`],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-[12px] text-[var(--muted)]">{label}</dt>
                <dd className="font-medium">{value}</dd>
              </div>
            ))}
          </dl>
          <Sample result={result} />
        </>
      ) : null}
      {result.skipped_count > 0 ? (
        <details className="text-[12.5px] text-[var(--muted)]">
          <summary className="w-fit cursor-pointer">{t("bank.skipped", { n: result.skipped_count })}</summary>
          <RowList rows={result.skipped} total={result.skipped_count} />
        </details>
      ) : null}
    </div>
  );
}

function PastFiles({ account }: { account: BankAccount }) {
  const { t, locale } = useI18n();
  const { data, error, isLoading, refetch } = useBankStatements(account.id);
  const remove = useRemoveStatement();
  const [pending, setPending] = React.useState<BankStatement | null>(null);
  if (isLoading) return <LoadingState />;
  if (!data) return <ErrorState compact error={error} onRetry={() => void refetch()} />;
  if (data.length === 0) return null;
  return (
    <section className={SECTION} aria-labelledby="bank-files">
      <h2 id="bank-files" className="text-[14px] font-semibold">
        {t("bank.files", { account: account.name })}
      </h2>
      <ul className="flex flex-col">
        {data.map((s) => (
          <li key={s.id} className="flex items-center gap-3 border-b border-[var(--border)] py-2 text-[13px] last:border-b-0">
            <span className="min-w-0 flex-1">
              <span className="font-medium [overflow-wrap:anywhere]">{s.file_name}</span>
              <span className="block text-[12px] text-[var(--muted)]">
                {formatDocDate(s.first_date, locale)} – {formatDocDate(s.last_date, locale)} · {t("bank.fileRows", { n: formatCount(s.rows_new) })} ·{" "}
                {s.created_by} {formatBusinessDateTime(s.created_at, locale)}
              </span>
            </span>
            <Button size="icon" variant="ghost" aria-label={t("bank.removeFile", { name: s.file_name })} onClick={() => setPending(s)}>
              <Trash2 aria-hidden className="h-4 w-4" />
            </Button>
          </li>
        ))}
      </ul>
      <Dialog open={pending !== null} onOpenChange={(open) => (open ? undefined : setPending(null))}>
        {pending ? (
          <ConfirmDelete
            title={t("bank.removeTitle")}
            body={t("bank.removeBody", { n: formatCount(pending.rows_new) })}
            errorText={bankError}
            run={() => remove.mutateAsync(pending.id)}
            onDone={() => {
              toast.success(t("bank.removed"));
              setPending(null);
            }}
            onClose={() => setPending(null)}
          />
        ) : null}
      </Dialog>
    </section>
  );
}

function ImportSteps({ accounts }: { accounts: BankAccount[] }) {
  const { t } = useI18n();
  const wanted = useSearchParams().get("account");
  const [accountId, setAccountId] = React.useState(() =>
    accounts.length === 1 ? accounts[0].id : (accounts.find((a) => String(a.id) === wanted)?.id ?? null),
  );
  const [file, setFile] = React.useState<File | null>(null);
  // The first rows of the file stay while other columns are tried, even when those don't fit.
  const [head, setHead] = React.useState<string[][]>([]);
  const [draft, setDraft] = React.useState<LayoutDraft>(EMPTY_LAYOUT);
  const [editing, setEditing] = React.useState(false);
  const [checked, setChecked] = React.useState(false);
  const preview = usePreviewStatement();
  const save = useImportStatement();
  const account = accounts.find((a) => a.id === accountId);
  const busy = save.isPending;

  const read = (chosen: File, into: number, layout: StatementLayout | null) => {
    setChecked(false);
    save.reset();
    preview.mutate(
      { accountId: into, file: chosen, layout },
      {
        onSuccess: (data) => {
          if (data.head.length > 0) setHead(data.head);
          if (layout) return;
          setDraft(data.layout ?? EMPTY_LAYOUT);
          setEditing(!data.error && !data.layout);
        },
      },
    );
  };
  const start = (chosen: File | null, into: number | null) => {
    setHead([]);
    setEditing(false);
    save.reset();
    preview.reset();
    if (chosen && into !== null) read(chosen, into, null);
  };
  const change = (next: LayoutDraft) => {
    setDraft(next);
    const layout = completeLayout(next);
    if (layout && file && accountId !== null) read(file, accountId, layout);
    else preview.reset();
  };

  const data: StatementPreview | undefined = preview.data;
  const result = data?.error ? null : (data?.result ?? null);
  const layout = completeLayout(draft);
  const canImport =
    !!result && !!layout && !preview.isPending && result.problem_count === 0 && result.rows_new > 0 && (!result.balance_check?.breaks || checked);

  if (save.data) {
    return (
      <Banner
        tone="good"
        title={t("bank.imported", { n: formatCount(save.data.rows_new) })}
        actions={
          <>
            <Link href={`/bank?account=${accountId}`} className={buttonVariants({ variant: "primary", size: "sm" })}>
              {t("bank.seeOpen")}
            </Link>
            <Button
              size="sm"
              onClick={() => {
                setFile(null);
                start(null, null);
              }}
            >
              {t("bank.importAnother")}
            </Button>
          </>
        }
      >
        {t(save.data.matched > 0 ? "bank.importedMatched" : "bank.importedNone", { n: formatCount(save.data.matched) })}
      </Banner>
    );
  }
  return (
    <>
      <section className={SECTION} aria-label={t("bank.stepFile")}>
        {accounts.length > 1 ? (
          <div className="max-w-[360px]">
            <Select
              id="import-account"
              ariaLabel={t("bank.account")}
              value={accountId === null ? "" : String(accountId)}
              placeholder={t("bank.chooseAccount")}
              disabled={busy}
              onChange={(value) => {
                setAccountId(Number(value));
                start(file, Number(value));
              }}
              options={accounts.map((a) => ({ value: String(a.id), label: a.number_tail ? `${a.name} …${a.number_tail}` : a.name }))}
            />
          </div>
        ) : (
          <p className="text-[13px] font-medium">
            {account?.name} {account?.number_tail ? <span className="mono text-[var(--muted)]">…{account.number_tail}</span> : null}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <label
            className={cn(
              buttonVariants({ variant: file ? "secondary" : "primary" }),
              "focus-within:outline-2 focus-within:outline-[var(--focus)] focus-within:outline-offset-2",
              (busy || accountId === null) && "pointer-events-none opacity-40",
            )}
          >
            <FileUp aria-hidden className="h-4 w-4" />
            {t(file ? "imports.chooseAnother" : "bank.chooseFile")}
            <input
              type="file"
              accept={ACCEPT}
              className="sr-only"
              disabled={busy || accountId === null}
              onChange={(e) => {
                const chosen = e.currentTarget.files?.[0];
                e.currentTarget.value = ""; // the same file again, edited, still counts as a change
                if (!chosen) return;
                setFile(chosen);
                start(chosen, accountId);
              }}
            />
          </label>
          <span className="min-w-0 text-[12.5px] text-[var(--muted)] [overflow-wrap:anywhere]">{file ? file.name : t("bank.fileHint")}</span>
        </div>
      </section>

      {preview.isError ? <ErrorState error={preview.error} onRetry={() => file && accountId !== null && read(file, accountId, layout)} /> : null}
      {data?.error ? <Banner tone="danger" title={t("bank.fileProblem")}>{fileProblemText(t, data.error)}</Banner> : null}
      {preview.isPending && head.length === 0 ? <LoadingState label={t("bank.reading")} /> : null}

      {head.length > 0 ? (
        <section className={SECTION} aria-labelledby="bank-columns">
          <div className="flex flex-wrap items-center gap-3">
            <div className="mr-auto">
              <h2 id="bank-columns" className="text-[14px] font-semibold">
                {t("bank.check")}
              </h2>
              <p className="text-[12.5px] text-[var(--muted)]">
                {t(editing && !layout ? "bank.checkNotFound" : data?.layout_source === "REMEMBERED" ? "bank.checkRemembered" : "bank.checkHint")}
              </p>
            </div>
            <Button aria-expanded={editing} onClick={() => setEditing((v) => !v)}>
              <SlidersHorizontal aria-hidden className="h-4 w-4" />
              {t(editing ? "bank.columnsDone" : "bank.columnsEdit")}
            </Button>
          </div>
          {editing ? (
            <div className="wc-view-in">
              <LayoutForm head={head} draft={draft} onChange={change} />
            </div>
          ) : null}
          {preview.isPending ? <LoadingState label={t("bank.reading")} /> : result ? <Result result={result} checked={checked} onChecked={setChecked} /> : null}
          <FormAlert error={save.isError ? bankError(t, save.error) : null} />
          <div className="flex flex-wrap items-center justify-end gap-3">
            {result && result.rows_new === 0 && result.rows_known > 0 ? <p className="mr-auto text-[13px]">{t("bank.allKnown")}</p> : null}
            <Button
              variant="primary"
              disabled={!canImport || busy}
              onClick={() => file && accountId !== null && layout && save.mutate({ accountId, file, layout })}
            >
              {busy ? t("bank.importing") : result && result.rows_new > 0 ? t("bank.importRows", { n: formatCount(result.rows_new) }) : t("bank.import")}
            </Button>
          </div>
        </section>
      ) : null}
      {account ? <PastFiles key={account.id} account={account} /> : null}
    </>
  );
}

/** I6: read a bank's own export file and add what is new. Nothing is saved until the person has seen it. */
export function StatementImportView() {
  const { t } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const { data, error, isLoading, refetch } = useBankAccounts(admin);
  const [adding, setAdding] = React.useState(false);
  const active = data?.filter((a) => a.is_active) ?? [];
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("bank.import")} subtitle={admin ? t("bank.importSubtitle") : undefined} />
      {!admin ? (
        <EmptyState title={t("gl.adminsOnlyTitle")} message={t("bank.adminsOnlyBody")} />
      ) : isLoading ? (
        <LoadingState />
      ) : !data ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : active.length === 0 ? (
        <EmptyState
          title={t("bank.noAccountTitle")}
          message={t("bank.noAccountBody")}
          action={
            data.length > 0 ? (
              // there are accounts, all turned off: they are turned on where they are kept
              <Button asChild variant="primary">
                <Link href="/settings/bank-accounts">{t("nav.bankAccounts")}</Link>
              </Button>
            ) : (
              <Button variant="primary" onClick={() => setAdding(true)}>
                <Landmark aria-hidden className="h-4 w-4" />
                {t("bank.addAccount")}
              </Button>
            )
          }
        />
      ) : (
        <ImportSteps accounts={active} />
      )}
      <BankAccountDialog open={adding} account={null} onClose={() => setAdding(false)} />
    </div>
  );
}
