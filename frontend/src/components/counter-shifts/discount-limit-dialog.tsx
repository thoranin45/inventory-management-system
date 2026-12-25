"use client";

import * as React from "react";
import { toast } from "sonner";

import { errorText, Field, inputCls } from "@/components/invoices/doc-parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { typedMoney } from "@/lib/counter-bill";
import { compareDecimals } from "@/lib/decimal";
import { useT } from "@/lib/i18n/client";
import { useCounterStart, useSaveCounterSettings } from "@/lib/query/counter-sales";

function Form({ start, onDone }: { start: string; onDone: () => void }) {
  const t = useT();
  const save = useSaveCounterSettings();
  const [value, setValue] = React.useState(String(Number(start)));
  const percent = typedMoney(value);
  const ready = percent !== null && compareDecimals(percent, "100") <= 0;
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready || percent === null) return;
        save.mutate(percent, {
          onSuccess: (saved) => {
            toast.success(t("counterShifts.limitSaved", { percent: Number(saved.cashier_discount_percent) }));
            onDone();
          },
        });
      }}
    >
      <Field label={t("counterShifts.limitField")}>
        <input
          autoFocus
          inputMode="decimal"
          autoComplete="off"
          className={inputCls}
          value={value}
          aria-invalid={!ready}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            if (/^\d{0,3}(\.\d{0,2})?$/.test(e.currentTarget.value)) setValue(e.currentTarget.value);
          }}
        />
      </Field>
      {save.isError ? (
        <p role="alert" className="text-[13px] text-[var(--danger)]">
          {errorText(save.error, t("common.somethingWrong")).message}
        </p>
      ) : null}
      <Button type="submit" variant="primary" className="self-end" disabled={!ready || save.isPending}>
        {t("counterShifts.limitSave")}
      </Button>
    </form>
  );
}

function Loaded({ onDone }: { onDone: () => void }) {
  const t = useT();
  const start = useCounterStart();
  if (start.isError) return <ErrorState error={start.error} onRetry={() => void start.refetch()} />;
  if (!start.data) return <LoadingState label={t("common.loading")} />;
  return <Form start={start.data.cashier_discount_percent} onDone={onDone} />;
}

/** How much a cashier takes off a bill before an admin has to say yes. */
export function DiscountLimitDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t("counterShifts.limitTitle")} description={t("counterShifts.limitBody")}>
        <Loaded onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
