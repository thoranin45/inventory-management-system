"use client";

import * as React from "react";
import Link from "next/link";
import { ListPlus, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { passwordFieldClass } from "@/components/account/change-password-form";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/states";
import type { GlAccount, QuickEntry } from "@/lib/api/schemas/gl";
import { useI18n } from "@/lib/i18n/client";
import { useAddSuggestedQuickEntries, useDeleteQuickEntry, useGlAccounts, useQuickEntries, useSaveQuickEntry } from "@/lib/query/gl";
import { accountName, ConfirmDelete, errorOf, Field, FormAlert, type FormError } from "./parts";
import { entriesOf, moneyAccounts } from "./money/quick-entry-model";

type Pending = { kind: "form"; entry: QuickEntry | null } | { kind: "delete"; entry: QuickEntry } | null;

const DIRECTIONS = ["PAY", "RECEIVE"] as const;

function EntryDialog({ entry, accounts, onClose }: { entry: QuickEntry | null; accounts: GlAccount[]; onClose: () => void }) {
  const { t, locale } = useI18n();
  const save = useSaveQuickEntry();
  const [direction, setDirection] = React.useState<QuickEntry["direction"]>(entry?.direction ?? "PAY");
  const [nameTh, setNameTh] = React.useState(entry?.name_th ?? "");
  const [nameEn, setNameEn] = React.useState(entry?.name_en ?? "");
  const [accountId, setAccountId] = React.useState(entry ? String(entry.account_id) : "");
  const [checked, setChecked] = React.useState(false);
  const [formError, setFormError] = React.useState<FormError | null>(null);
  const nameError = checked && !nameTh.trim() ? t("gl.errNameRequired") : "";
  const accountError = checked && !accountId ? t("entry.errAccount") : "";

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setChecked(true);
    setFormError(null);
    if (!nameTh.trim() || !accountId) return;
    const values = { direction, name_th: nameTh.trim(), name_en: nameEn.trim() || null, account_id: Number(accountId) };
    save.mutateAsync({ id: entry?.id ?? null, values }).then(
      () => {
        toast.success(t("gl.saved", { name: values.name_th }));
        onClose();
      },
      (error) => setFormError(errorOf(t, error)),
    );
  };
  const text = (id: string, value: string, onChange: (value: string) => void, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <input
      id={id}
      autoComplete="off"
      maxLength={200}
      className={passwordFieldClass}
      value={value}
      onChange={(e) => onChange(e.currentTarget.value)}
      {...props}
    />
  );
  return (
    <DialogContent title={t(entry ? "money.editEntry" : "money.addEntry")} description={t("money.entryLede")}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field id="quick-direction" label={t("money.kind")}>
          <Select
            id="quick-direction"
            value={direction}
            onChange={(value) => setDirection(value as QuickEntry["direction"])}
            options={DIRECTIONS.map((value) => ({ value, label: t(`money.tab_${value}`) }))}
          />
        </Field>
        <Field id="quick-name-th" label={t("money.nameTh")} error={nameError}>
          {text("quick-name-th", nameTh, setNameTh, {
            placeholder: t("money.nameExample"),
            "aria-invalid": !!nameError,
            "aria-describedby": nameError ? "quick-name-th-note" : undefined,
          })}
        </Field>
        <Field id="quick-name-en" label={t("money.nameEn")}>
          {text("quick-name-en", nameEn, setNameEn)}
        </Field>
        <Field id="quick-account" label={t("gl.colAccount")} hint={t("money.accountHint")} error={accountError}>
          <Select
            id="quick-account"
            value={accountId}
            onChange={setAccountId}
            placeholder={t("posting.chooseAccount")}
            invalid={!!accountError}
            describedBy="quick-account-note"
            options={accounts
              .filter((a) => !a.is_group && a.is_active && !a.is_money)
              .map((a) => ({ value: String(a.id), code: a.code, label: accountName(a, locale) }))}
          />
        </Field>
        <FormAlert error={formError} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("gl.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {save.isPending ? t("gl.saving") : t("gl.save")}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}

/** The plain-language list behind the "Money in and out" page, and which accounts are cash or a bank. */
export function QuickEntries() {
  const { t, locale } = useI18n();
  const chart = useGlAccounts();
  const { data, isLoading, error, refetch } = useQuickEntries();
  const suggest = useAddSuggestedQuickEntries();
  const remove = useDeleteQuickEntry();
  const [pending, setPending] = React.useState<Pending>(null);
  const close = () => setPending(null);

  if (chart.isLoading || isLoading) return <LoadingState />;
  if (!chart.data || !data) {
    return (
      <ErrorState
        error={chart.error ?? error}
        onRetry={() => {
          void chart.refetch();
          void refetch();
        }}
      />
    );
  }
  const accounts = chart.data;
  const money = moneyAccounts(accounts);
  const addSuggested = () => {
    suggest.mutateAsync().then(
      (next) => {
        if (next.length > data.length) toast.success(t("money.suggestedAdded", { n: next.length - data.length }));
        else toast.info(t("money.suggestedNone"));
      },
      (e) => toast.error(errorOf(t, e).message),
    );
  };
  const actions = (entry: QuickEntry) => (
    <span className="flex justify-end gap-1">
      <Button size="icon" variant="ghost" aria-label={t("money.editOf", { name: accountName(entry, locale) })} onClick={() => setPending({ kind: "form", entry })}>
        <Pencil aria-hidden className="h-4 w-4" />
      </Button>
      <Button size="icon" variant="ghost" aria-label={t("money.deleteOf", { name: accountName(entry, locale) })} onClick={() => setPending({ kind: "delete", entry })}>
        <Trash2 aria-hidden className="h-4 w-4" />
      </Button>
    </span>
  );
  const account = (entry: QuickEntry) => (
    <span>
      <span className="mono mr-2 text-[12.5px] text-[var(--muted)]">{entry.account_code}</span>
      {accountName({ name_th: entry.account_name_th, name_en: entry.account_name_en }, locale)}
    </span>
  );
  const columns: Column<QuickEntry>[] = [
    { key: "name", header: t("money.colWhat"), cell: (entry) => <span className="font-medium">{accountName(entry, locale)}</span> },
    { key: "account", header: t("gl.colAccount"), cell: account },
    { key: "actions", header: t("gl.colActions"), align: "right", cell: actions },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start gap-3">
        <p className="mr-auto max-w-[72ch] text-[12.5px] text-[var(--muted)]">
          {t("money.setupIntro")}{" "}
          <Link href="/money" className="text-[var(--foreground)] underline">
            {t("money.title")}
          </Link>
        </p>
        <Button disabled={suggest.isPending} onClick={addSuggested}>
          <ListPlus aria-hidden className="h-4 w-4" />
          {suggest.isPending ? t("gl.saving") : t("money.addSuggested")}
        </Button>
        <Button variant="primary" onClick={() => setPending({ kind: "form", entry: null })}>
          <Plus aria-hidden className="h-4 w-4" />
          {t("money.addEntry")}
        </Button>
      </div>
      <p className="rounded-[var(--r-md)] bg-[var(--surface-sunken)] px-4 py-3 text-[12.5px]">
        <span className="font-medium">{t("money.moneyAccounts")}</span>{" "}
        {money.length > 0 ? money.map((a) => `${a.code} ${accountName(a, locale)}`).join(", ") : t("money.noMoneyAccounts")}{" "}
        <span className="text-[var(--muted)]">{t("money.moneyAccountsHint")}</span>
      </p>
      {DIRECTIONS.map((direction) => (
        <section key={direction} aria-labelledby={`quick-${direction}`} className="flex flex-col gap-2">
          <h2 id={`quick-${direction}`} className="text-[14px] font-semibold">
            {t(`money.tab_${direction}`)}
          </h2>
          <DataTable<QuickEntry>
            columns={columns}
            rows={entriesOf(data, direction)}
            getRowKey={(entry) => String(entry.id)}
            emptyMessage={t("money.listEmpty")}
            tabletLayout="table"
            renderCard={(entry) => ({
              title: accountName(entry, locale),
              meta: (
                <>
                  {account(entry)}
                  <span className="ml-auto">{actions(entry)}</span>
                </>
              ),
            })}
          />
        </section>
      ))}
      <Dialog open={pending !== null} onOpenChange={(open) => (open ? null : close())}>
        {pending?.kind === "form" ? <EntryDialog entry={pending.entry} accounts={accounts} onClose={close} /> : null}
        {pending?.kind === "delete" ? (
          <ConfirmDelete
            title={t("money.deleteTitle", { name: accountName(pending.entry, locale) })}
            body={t("money.deleteBody")}
            run={() => remove.mutateAsync(pending.entry.id)}
            onDone={close}
            onClose={close}
          />
        ) : null}
      </Dialog>
    </div>
  );
}
