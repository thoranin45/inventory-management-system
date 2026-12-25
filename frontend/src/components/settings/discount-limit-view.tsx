"use client";

import * as React from "react";
import { toast } from "sonner";

import { errorText, Field, inputCls } from "@/components/invoices/doc-parts";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Panel, PanelBody } from "@/components/ui/panel";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { isAdmin } from "@/lib/auth/permissions";
import { typedMoney } from "@/lib/counter-bill";
import { compareDecimals } from "@/lib/decimal";
import { useT } from "@/lib/i18n/client";
import { useCounterStart, useSaveCounterSettings } from "@/lib/query/counter-sales";

function Form({ start }: { start: string }) {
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
            const now = Number(saved.cashier_discount_percent);
            setValue(String(now));
            toast.success(t("counterShifts.limitSaved", { percent: now }));
          },
        });
      }}
    >
      <p className="text-[13px] text-[var(--muted)]">{t("counterShifts.limitBody")}</p>
      <Field label={t("counterShifts.limitField")}>
        <input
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

function Loaded() {
  const t = useT();
  const start = useCounterStart();
  if (start.isError) return <ErrorState error={start.error} onRetry={() => void start.refetch()} />;
  if (!start.data) return <LoadingState label={t("common.loading")} />;
  return (
    <Panel className="wc-view-in max-w-[560px]">
      <PanelBody>
        <Form start={start.data.cashier_discount_percent} />
      </PanelBody>
    </Panel>
  );
}

/** How much a cashier takes off a bill before an admin has to say yes. */
export function DiscountLimitView() {
  const t = useT();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("nav.discountLimit")} />
      {admin ? <Loaded /> : <EmptyState title={t("invoices.adminsOnlyTitle")} message={t("settings.adminsOnlyBody")} />}
    </div>
  );
}
