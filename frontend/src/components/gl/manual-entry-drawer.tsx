"use client";

import * as React from "react";
import { toast } from "sonner";

import { passwordFieldClass } from "@/components/account/change-password-form";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { ErrorState, LoadingState } from "@/components/ui/states";
import type { GlAccount, JournalEntryDetail, PostingSetup } from "@/lib/api/schemas/gl";
import { newClientRequestId } from "@/lib/api/schemas/payments";
import { businessToday } from "@/lib/business-date";
import { useI18n } from "@/lib/i18n/client";
import { useGlAccounts, usePostingSetup, usePostManualEntry } from "@/lib/query/gl";
import { EntryLines } from "./entry-lines";
import { linesOfEntry, linesProblem, newLine, toLineInputs } from "./entry-lines-model";
import { errorOf, Field, FormAlert, type FormError } from "./parts";

function EntryForm({
  accounts,
  setup,
  copy,
  onClose,
  onPosted,
}: {
  accounts: GlAccount[];
  setup: PostingSetup;
  copy: JournalEntryDetail | null;
  onClose: () => void;
  onPosted: (entry: JournalEntryDetail) => void;
}) {
  const { t } = useI18n();
  const post = usePostManualEntry();
  // One key per opened form: a double click or a retry after a lost answer gives the same entry.
  const [key] = React.useState(newClientRequestId);
  const [date, setDate] = React.useState(businessToday);
  const [description, setDescription] = React.useState(copy?.description ?? "");
  const [lines, setLines] = React.useState(() => (copy ? linesOfEntry(copy) : [newLine(), newLine()]));
  const [checked, setChecked] = React.useState(false);
  const [formError, setFormError] = React.useState<FormError | null>(null);
  const dateError = checked && !date ? t("posting.errStartRequired") : "";
  const textError = checked && !description.trim() ? t("entry.errDescription") : "";
  const problem = linesProblem(lines);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setChecked(true);
    setFormError(null);
    if (!date || !description.trim() || problem) return;
    post.mutateAsync({ key, values: { entry_date: date, description: description.trim(), lines: toLineInputs(lines) } }).then(
      (entry) => {
        toast.success(t("entry.posted", { n: entry.entry_number }));
        onPosted(entry);
      },
      (error) => setFormError(errorOf(t, error)),
    );
  };

  return (
    <form onSubmit={submit} className="wc-form flex flex-col gap-4" noValidate aria-label={t("entry.newTitle")}>
      <div className="grid gap-4 sm:grid-cols-[200px_minmax(0,1fr)]">
        <Field id="entry-date" label={t("posting.colDate")} error={dateError}>
          <DateInput
            id="entry-date"
            value={date}
            onChange={setDate}
            invalid={!!dateError}
            describedBy={dateError ? "entry-date-note" : undefined}
          />
        </Field>
        <Field id="entry-text" label={t("posting.colDescription")} error={textError}>
          <input
            id="entry-text"
            autoComplete="off"
            maxLength={500}
            placeholder={t("entry.descriptionExample")}
            aria-invalid={!!textError}
            aria-describedby={textError ? "entry-text-note" : undefined}
            className={passwordFieldClass}
            value={description}
            onChange={(e) => setDescription(e.currentTarget.value)}
          />
        </Field>
      </div>
      <EntryLines lines={lines} onChange={setLines} accounts={accounts} setup={setup} showErrors={checked} />
      {checked && problem ? (
        <p role="alert" className="text-[12.5px] text-[var(--danger)]">
          {t(problem)}
        </p>
      ) : null}
      <FormAlert error={formError} />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <p className="mr-auto max-w-[52ch] text-[12.5px] text-[var(--muted)]">{t("entry.finalNote")}</p>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t("gl.cancel")}
        </Button>
        <Button type="submit" variant="primary" disabled={post.isPending}>
          {post.isPending ? t("entry.postingNow") : t("entry.post")}
        </Button>
      </div>
    </form>
  );
}

function Loaded(props: { copy: JournalEntryDetail | null; onClose: () => void; onPosted: (entry: JournalEntryDetail) => void }) {
  const chart = useGlAccounts();
  const setup = usePostingSetup();
  if (chart.isLoading || setup.isLoading) return <LoadingState />;
  if (!chart.data || !setup.data) {
    return (
      <ErrorState
        error={chart.error ?? setup.error}
        onRetry={() => {
          void chart.refetch();
          void setup.refetch();
        }}
      />
    );
  }
  return <EntryForm accounts={chart.data} setup={setup.data} {...props} />;
}

/** GL2: a journal entry made by hand; `copy` starts from the lines of another one. */
export function ManualEntryDrawer({
  open,
  copy,
  onClose,
  onPosted,
}: {
  open: boolean;
  copy: JournalEntryDetail | null;
  onClose: () => void;
  onPosted: (entry: JournalEntryDetail) => void;
}) {
  const { t } = useI18n();
  return (
    <Drawer open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <DrawerContent title={t("entry.newTitle")} className="w-[min(max(var(--drawer-w),960px),100vw)]">
        {open ? <Loaded copy={copy} onClose={onClose} onPosted={onPosted} /> : null}
      </DrawerContent>
    </Drawer>
  );
}
