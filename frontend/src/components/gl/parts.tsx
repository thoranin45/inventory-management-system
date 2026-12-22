"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { DialogContent } from "@/components/ui/dialog";
import { isApiError } from "@/lib/api/errors";
import type { AccountType, GlAccount } from "@/lib/api/schemas/gl";
import { useI18n } from "@/lib/i18n/client";
import type { MessageKey, MessageVars } from "@/lib/i18n/translate";
import { cn } from "@/lib/utils";

/** Pieces shared by the tabs of the Accounting setup page and the journal. */

export type T = (key: MessageKey, vars?: MessageVars) => string;

export const TYPE_LABEL: Record<AccountType, MessageKey> = {
  ASSET: "gl.typeAsset",
  LIABILITY: "gl.typeLiability",
  EQUITY: "gl.typeEquity",
  REVENUE: "gl.typeRevenue",
  EXPENSE: "gl.typeExpense",
};

/** The account's name in the page's language (the Thai name is always there). */
export function accountName(account: Pick<GlAccount, "name_th" | "name_en">, locale: string): string {
  return locale === "th" ? account.name_th : account.name_en || account.name_th;
}

export interface FormError {
  message: string;
  requestId?: string;
}

/** Server messages from the gl_*.py services. A group in the pattern becomes {n} in the text. */
const SERVER_MESSAGE: [RegExp, MessageKey][] = [
  [/^Account code already exists$/, "gl.srvCodeTaken"],
  [/^Account not found$/, "gl.srvAccountGone"],
  [/^The type can't change once/, "gl.srvTypeLocked"],
  [/^An account with journal entries can't become a group$/, "gl.srvGroupLocked"],
  [/^An account with journal entries can't be deleted/, "gl.srvDeleteUsed"],
  [/^Move or delete the accounts inside this group first$/, "gl.srvGroupNotEmpty"],
  [/^Turn off the accounts inside this group first$/, "gl.srvGroupHasActive"],
  [/^The group is turned off; turn it on first$/, "gl.srvParentOff"],
  [/^An account can't be placed inside itself$/, "gl.srvInsideItself"],
  [/^The chart of accounts already has accounts$/, "gl.srvChartNotEmpty"],
  [/^Fiscal years must follow each other/, "gl.srvYearsNotAdjacent"],
  [/^A fiscal year with this name already exists$/, "gl.srvYearNameTaken"],
  [/^A fiscal year with journal entries can't be deleted$/, "gl.srvYearUsed"],
  [/^Only the first or the last fiscal year can be deleted$/, "gl.srvYearInMiddle"],
  [/^Fiscal year not found$/, "gl.srvYearGone"],
  [/^Choose an account for every posting rule first/, "posting.srvRulesMissing"],
  [/^No fiscal year covers/, "posting.srvNoYear"],
  [/^The start date can't change once/, "posting.startDateLocked"],
  [/^Account \S+ is turned off$/, "posting.srvAccountOff"],
  [/^A posting rule uses this account/, "posting.srvInARule"],
  [/^An everyday entry uses this account/, "money.srvInUse"],
  [/^An everyday entry with this name already exists$/, "money.srvNameTaken"],
  [/^Everyday entry not found$/, "money.srvGone"],
  [/^Account \S+ holds money/, "money.srvHoldsMoney"],
  [/^Account (\S+) is kept by documents/, "money.srvKeptByDocuments"],
  [/^Posting is turned off$/, "posting.srvOff"],
  [/^Remove the opening balances before changing the start date$/, "posting.startDateLockedOpening"],
  [/^Choose a date after the document's own date/, "posting.srvMoveDate"],
  [/^Only a document whose period is closed/, "posting.srvMoveGone"],
  [/^A year can't be added before a closed period$/, "gl.srvYearBeforeClosed"],
  [/^The accounting period .* is closed$/, "entry.srvPeriodClosed"],
  [/^The entry is dated before the opening balances/, "entry.srvBeforeOpening"],
  [/^Idempotency-Key already used/, "entry.srvAlreadyPosted"],
  [/^(\S+) is already reversed$/, "entry.srvAlreadyReversed"],
  [/^(\S+) is dated before the opening balances/, "opening.srvEarlierEntry"],
  [/^The opening balances have changed since/, "opening.srvChanged"],
  [/^There are no opening balances$/, "opening.srvChanged"],
  [/^Choose the start date of the ledger first$/, "opening.noStartTitle"],
  [/^The period can't be closed yet/, "closing.srvNotYet"],
  [/^This period is already (?:open|closed)$/, "closing.srvChanged"],
];

export function errorOf(t: T, error: unknown): FormError {
  if (!isApiError(error)) return { message: t("common.somethingWrong") };
  const known = SERVER_MESSAGE.find(([pattern]) => pattern.test(error.message));
  return {
    message: known ? t(known[1], { n: known[0].exec(error.message)?.[1] ?? "" }) : error.userMessage || t("common.somethingWrong"),
    requestId: error.requestId,
  };
}

export function FormAlert({ error }: { error: FormError | null }) {
  const { t } = useI18n();
  if (!error) return null;
  return (
    <div
      role="alert"
      className="flex flex-col gap-1 rounded-[var(--r-sm)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[var(--danger-subtle)] px-3 py-2 text-[12px] text-[var(--danger)]"
    >
      <span>{error.message}</span>
      {error.requestId ? (
        <span className="text-[11px] text-[var(--muted)]">
          {t("common.requestId")} <span className="mono select-all">{error.requestId}</span>
        </span>
      ) : null}
    </div>
  );
}

/** A labelled form row with a hint that turns into the field's error. */
export function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}) {
  const note = error || hint;
  return (
    <div className="flex min-w-0 flex-col gap-[5px]">
      <label htmlFor={id} className="text-[12px] font-medium">
        {label}
      </label>
      {children}
      {note ? (
        <span id={`${id}-note`} className={cn("text-[11.5px]", error ? "text-[var(--danger)]" : "text-[var(--faint)]")}>
          {note}
        </span>
      ) : null}
    </div>
  );
}

export function ConfirmDelete({
  title,
  body,
  run,
  onDone,
  onClose,
  errorText = errorOf,
}: {
  title: string;
  body: string;
  run(): Promise<unknown>;
  errorText?: typeof errorOf;
  onDone: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<FormError | null>(null);
  const confirm = () => {
    setBusy(true);
    setError(null);
    run().then(onDone, (e) => {
      setError(errorText(t, e));
      setBusy(false);
    });
  };
  return (
    <DialogContent title={title} description={body}>
      <FormAlert error={error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>
          {t("gl.cancel")}
        </Button>
        <Button type="button" variant="danger" disabled={busy} onClick={confirm}>
          {busy ? t("gl.saving") : t("gl.delete")}
        </Button>
      </div>
    </DialogContent>
  );
}
