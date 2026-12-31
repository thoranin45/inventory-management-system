"use client";

import * as React from "react";
import Link from "next/link";
import { CalendarClock, FileInput, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Panel, PanelHead } from "@/components/ui/panel";
import { Banner, EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import type { GlAccount, JournalEntryDetail, OpeningSuggestion, PostingSetup } from "@/lib/api/schemas/gl";
import { formatDocDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import {
  useGlAccounts,
  useOpeningBalances,
  usePostingSetup,
  useRemoveOpeningBalances,
  useSaveOpeningBalances,
  useSuggestOpeningBalances,
} from "@/lib/query/gl";
import { EntryAccounts } from "./entry-accounts";
import { clearingAccount, linesOfEntry, linesProblem, newLine, toLineInputs, withSuggestion, type DraftLine } from "./entry-lines-model";
import { EntryLines } from "./entry-lines";
import { ConfirmDelete, errorOf, FormAlert, type FormError } from "./parts";

function SuggestionNotes({ suggestion }: { suggestion: OpeningSuggestion }) {
  const { t, locale } = useI18n();
  const notes = [
    suggestion.lines.length === 0 ? t("opening.nothingFound") : null,
    suggestion.started ? null : t("opening.notStarted", { date: formatDocDate(suggestion.start_date, locale) }),
    suggestion.started && !suggestion.inventory_exact ? t("opening.inventoryInexact") : null,
    Number(suggestion.unknown_cost_quantity) > 0 ? t("opening.unknownCost") : null,
  ].filter((note) => note !== null);
  return (
    <Banner tone={notes.length ? "warning" : "info"} title={t("opening.filledTitle")}>
      <p>{t("opening.filledBody")}</p>
      {notes.map((note) => (
        <p key={note} className="mt-1">
          {note}
        </p>
      ))}
    </Banner>
  );
}

function OpeningForm({
  date,
  current,
  accounts,
  setup,
  onClose,
}: {
  date: string;
  current: JournalEntryDetail | null;
  accounts: GlAccount[];
  setup: PostingSetup;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const save = useSaveOpeningBalances();
  const suggest = useSuggestOpeningBalances();
  const [lines, setLines] = React.useState<DraftLine[]>(() => (current ? linesOfEntry(current) : [newLine(), newLine()]));
  const [checked, setChecked] = React.useState(false);
  const [formError, setFormError] = React.useState<FormError | null>(null);
  const problem = linesProblem(lines);

  const fill = () => {
    setFormError(null);
    suggest.mutateAsync().then(
      (suggestion) => setLines((now) => withSuggestion(now, suggestion, setup)),
      (error) => setFormError(errorOf(t, error)),
    );
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setChecked(true);
    setFormError(null);
    if (problem) return;
    save.mutateAsync({ replaces_entry_id: current?.id ?? null, lines: toLineInputs(lines) }).then(
      (saved) => {
        toast.success(t("opening.saved", { n: saved.entry?.entry_number ?? "" }));
        onClose();
      },
      (error) => setFormError(errorOf(t, error)),
    );
  };

  return (
    <Panel aria-label={t("opening.formTitle", { date })}>
      <PanelHead title={t("opening.formTitle", { date })} />
      <form onSubmit={submit} className="flex flex-col gap-4 p-[18px]" noValidate>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-[72ch] text-[12.5px] text-[var(--muted)]">{t("opening.formLede")}</p>
          <Button type="button" variant="secondary" disabled={suggest.isPending} onClick={fill}>
            <FileInput aria-hidden className="h-4 w-4" />
            {suggest.isPending ? t("opening.filling") : t("opening.fill")}
          </Button>
        </div>
        {suggest.data ? <SuggestionNotes suggestion={suggest.data} /> : null}
        <EntryLines
          lines={lines}
          onChange={setLines}
          accounts={accounts}
          setup={setup}
          showErrors={checked}
          balanceAccountId={clearingAccount(setup)}
        />
        {checked && problem ? (
          <p role="alert" className="text-[12.5px] text-[var(--danger)]">
            {t(problem)}
          </p>
        ) : null}
        <FormAlert error={formError} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("gl.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {save.isPending ? t("gl.saving") : t("opening.save")}
          </Button>
        </div>
      </form>
    </Panel>
  );
}

/** GL2: the balances the ledger starts with, one entry dated the start date of posting. */
export function OpeningBalances({ onGoToPosting }: { onGoToPosting: () => void }) {
  const { t, locale } = useI18n();
  const opening = useOpeningBalances();
  const chart = useGlAccounts();
  const setup = usePostingSetup();
  const remove = useRemoveOpeningBalances();
  const [mode, setMode] = React.useState<"view" | "edit" | "remove">("view");
  const done = () => setMode("view");

  if (opening.isLoading || chart.isLoading || setup.isLoading) return <LoadingState />;
  if (!opening.data || !chart.data || !setup.data) {
    return (
      <ErrorState
        error={opening.error ?? chart.error ?? setup.error}
        onRetry={() => {
          void opening.refetch();
          void chart.refetch();
          void setup.refetch();
        }}
      />
    );
  }
  const { start_date: start, entry } = opening.data;
  if (start === null) {
    return (
      <EmptyState
        title={t("opening.noStartTitle")}
        message={t("opening.noStartBody")}
        action={
          <Button variant="primary" onClick={onGoToPosting}>
            <CalendarClock aria-hidden className="h-4 w-4" />
            {t("opening.goToPosting")}
          </Button>
        }
      />
    );
  }
  const date = formatDocDate(start, locale);
  if (mode === "edit") {
    // keyed: a change made elsewhere starts the form again from what is saved
    return (
      <OpeningForm key={entry?.id ?? "new"} date={date} current={entry} accounts={chart.data} setup={setup.data} onClose={done} />
    );
  }
  if (entry === null) {
    return (
      <EmptyState
        title={t("opening.emptyTitle", { date })}
        message={t("opening.emptyBody")}
        action={
          <Button variant="primary" onClick={() => setMode("edit")}>
            <Pencil aria-hidden className="h-4 w-4" />
            {t("opening.start")}
          </Button>
        }
      />
    );
  }
  return (
    <Panel aria-label={t("opening.formTitle", { date })}>
      <PanelHead
        title={t("opening.formTitle", { date })}
        aside={
          <Link href={`/journal/${entry.id}`} className="mono underline">
            {entry.entry_number}
          </Link>
        }
      />
      <div className="flex flex-col gap-4 p-[18px]">
        <div className="overflow-clip rounded-[var(--r-md)] border border-[var(--border)]">
          <EntryAccounts entry={entry} />
        </div>
        <p className="max-w-[80ch] text-[12.5px] text-[var(--muted)]">{t("opening.editHint")}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={() => setMode("remove")}>
            <Trash2 aria-hidden className="h-4 w-4 text-[var(--danger)]" />
            {t("opening.remove")}
          </Button>
          <Button variant="secondary" onClick={() => setMode("edit")}>
            <Pencil aria-hidden className="h-4 w-4" />
            {t("opening.edit")}
          </Button>
        </div>
      </div>
      <Dialog open={mode === "remove"} onOpenChange={(open) => (open ? null : done())}>
        {mode === "remove" ? (
          <ConfirmDelete
            title={t("opening.removeTitle")}
            body={t("opening.removeBody", { n: entry.entry_number })}
            run={() => remove.mutateAsync(entry.id)}
            onDone={() => {
              toast.success(t("opening.removed"));
              done();
            }}
            onClose={done}
          />
        ) : null}
      </Dialog>
    </Panel>
  );
}
