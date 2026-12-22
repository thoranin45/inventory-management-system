"use client";

import * as React from "react";
import { toast } from "sonner";

import { passwordFieldClass } from "@/components/account/change-password-form";
import { Button } from "@/components/ui/button";
import { DialogContent } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { useI18n } from "@/lib/i18n/client";
import { useReopenPeriod } from "@/lib/query/gl";
import { errorOf, Field, FormAlert, type FormError } from "./parts";
import { monthOf, rangeText, type Period } from "./periods";

/** Reopen the chosen period and every closed one after it. */
export function ReopenPeriodDialog({ periods, onClose }: { periods: Period[]; onClose: () => void }) {
  const { t, locale } = useI18n();
  const reopen = useReopenPeriod();
  const [chosen, setChosen] = React.useState(String(periods[periods.length - 1].id));
  const [reason, setReason] = React.useState("");
  const [reasonError, setReasonError] = React.useState("");
  const [formError, setFormError] = React.useState<FormError | null>(null);
  const affected = periods.slice(periods.findIndex((p) => String(p.id) === chosen));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!reason.trim()) {
      setReasonError(t("entry.errReason"));
      return;
    }
    reopen.mutateAsync({ id: Number(chosen), reason: reason.trim() }).then(
      (changed) => {
        toast.success(t("closing.reopened", { range: rangeText(changed.periods, locale) }));
        onClose();
      },
      (error) => setFormError(errorOf(t, error)),
    );
  };
  return (
    <DialogContent title={t("closing.reopenTitle")} description={t("closing.reopenLede")} className="w-[min(500px,94vw)]">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field id="reopen-from" label={t("closing.reopenFrom")}>
          <Select
            id="reopen-from"
            value={chosen}
            onChange={setChosen}
            options={[...periods].reverse().map((p) => ({ value: String(p.id), label: monthOf(p, locale) }))}
          />
        </Field>
        <Field id="reopen-reason" label={t("entry.reason")} error={reasonError}>
          <input
            id="reopen-reason"
            autoComplete="off"
            maxLength={300}
            aria-invalid={!!reasonError}
            aria-describedby={reasonError ? "reopen-reason-note" : undefined}
            className={passwordFieldClass}
            value={reason}
            onChange={(e) => {
              setReason(e.currentTarget.value);
              setReasonError("");
            }}
          />
        </Field>
        <p className="text-[13px] font-medium">{t("closing.willReopen", { n: affected.length, range: rangeText(affected, locale) })}</p>
        <FormAlert error={formError} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("gl.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={reopen.isPending}>
            {reopen.isPending ? t("gl.saving") : t("closing.reopen")}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}
