"use client";

import * as React from "react";
import { toast } from "sonner";

import { passwordFieldClass } from "@/components/account/change-password-form";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { DialogContent } from "@/components/ui/dialog";
import type { JournalEntryDetail } from "@/lib/api/schemas/gl";
import { businessToday } from "@/lib/business-date";
import { useI18n } from "@/lib/i18n/client";
import { useReverseManualEntry } from "@/lib/query/gl";
import { errorOf, Field, FormAlert, type FormError } from "./parts";

/** Take back an entry made by hand with a second one. */
export function ReverseDialog({ entry, onClose, onReversed }: { entry: JournalEntryDetail; onClose: () => void; onReversed: (id: number) => void }) {
  const { t } = useI18n();
  const reverse = useReverseManualEntry();
  const [date, setDate] = React.useState(() => (businessToday() < entry.entry_date ? entry.entry_date : businessToday()));
  const [reason, setReason] = React.useState("");
  const [checked, setChecked] = React.useState(false);
  const [formError, setFormError] = React.useState<FormError | null>(null);
  const dateError = checked && !date ? t("posting.errStartRequired") : "";
  const reasonError = checked && !reason.trim() ? t("entry.errReason") : "";

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setChecked(true);
    setFormError(null);
    if (!date || !reason.trim()) return;
    reverse.mutateAsync({ id: entry.id, entry_date: date, reason: reason.trim() }).then(
      (reversal) => {
        toast.success(t("entry.reversedToast", { n: entry.entry_number, by: reversal.entry_number }));
        onReversed(reversal.id);
      },
      (error) => setFormError(errorOf(t, error)),
    );
  };
  return (
    <DialogContent title={t("entry.reverseTitle", { n: entry.entry_number })} description={t("entry.reverseLede")}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field id="reverse-date" label={t("posting.colDate")} error={dateError}>
          <DateInput
            id="reverse-date"
            value={date}
            onChange={setDate}
            min={entry.entry_date}
            invalid={!!dateError}
            describedBy={dateError ? "reverse-date-note" : undefined}
          />
        </Field>
        <Field id="reverse-reason" label={t("entry.reason")} error={reasonError}>
          <input
            id="reverse-reason"
            autoComplete="off"
            maxLength={300}
            aria-invalid={!!reasonError}
            aria-describedby={reasonError ? "reverse-reason-note" : undefined}
            className={passwordFieldClass}
            value={reason}
            onChange={(e) => setReason(e.currentTarget.value)}
          />
        </Field>
        <FormAlert error={formError} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("gl.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={reverse.isPending}>
            {reverse.isPending ? t("gl.saving") : t("entry.reverse")}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}
