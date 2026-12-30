"use client";

import * as React from "react";
import { Plus, X } from "lucide-react";
import { toast } from "sonner";

import { Field, inputCls } from "@/components/invoices/doc-parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Select } from "@/components/ui/select";
import { EXTRA_KINDS, OVERTIME_TIMES, type ExtraKind, type PayExtra, type PayRunDetail, type PayRunItem, type PayRunLine, type TaxWorking } from "@/lib/api/schemas/payroll";
import { isZero } from "@/lib/decimal";
import { formatMoney } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { useUpdatePayRun } from "@/lib/query/payroll";
import { amountOf, DIALOG, FormButtons } from "./employee-form";
import { PayrollError } from "./payroll-parts";

/** One person's part of a pay run: days, overtime and other extras, and how the tax came about. */

/** "24.00" → "24", "7.50" → "7.5" */
export const plain = (value: string) => (value.includes(".") ? value.replace(/\.?0+$/, "") : value) || "0";
/** Someone paid by the day whose days nobody has filled in. */
export const daysMissing = (item: PayRunItem) => item.pay_basis === "DAILY" && isZero(item.days ?? "0");
export const maxDays = (item: PayRunItem) => (item.pay_basis === "DAILY" ? 31 : 30);

export function badDays(item: PayRunItem, text: string): boolean {
  const days = text.trim();
  return days === "" ? item.pay_basis === "DAILY" : !/^\d{1,2}(\.\d{1,2})?$/.test(days) || Number(days) > maxDays(item);
}
export const daysText = (item: PayRunItem) => (item.days && !daysMissing(item) ? plain(item.days) : "");

const extraLine = (extra: PayExtra): PayRunLine["extras"][number] =>
  extra.kind === "OVERTIME"
    ? { kind: extra.kind, label: extra.label, hours: extra.hours ?? "", multiplier: extra.multiplier ?? "" }
    : { kind: extra.kind, label: extra.label, amount: extra.amount };
/** A person as the draft has them: saving one person sends the others unchanged. */
export const lineOf = (item: PayRunItem): PayRunLine => ({ employee_id: item.employee_id, days: item.days, extras: item.extras.map(extraLine) });

export function DaysField({ item, value, onChange, invalid, disabled }: {
  item: PayRunItem;
  value: string;
  onChange: (days: string) => void;
  invalid: boolean;
  disabled?: boolean;
}) {
  const t = useT();
  const daily = item.pay_basis === "DAILY";
  return (
    <Field
      label={t(daily ? "payroll.daysDaily" : "payroll.daysMonthly")}
      hint={daily ? undefined : t("payroll.daysMonthlyHint")}
      error={invalid ? t("payroll.badDays", { max: maxDays(item) }) : undefined}
      htmlFor={`days-${item.id}`}
    >
      <input
        id={`days-${item.id}`}
        inputMode="decimal"
        className={inputCls}
        disabled={disabled}
        aria-invalid={invalid}
        placeholder={daily ? "0" : t("payroll.wholeMonth")}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
      />
    </Field>
  );
}

interface ExtraRow {
  key: number;
  kind: ExtraKind;
  label: string;
  hours: string;
  multiplier: string;
  amount: string;
}
const hoursOf = (text: string) => {
  const hours = text.trim();
  return /^\d{1,3}(\.\d{1,2})?$/.test(hours) && !isZero(hours) && Number(hours) <= 400 ? hours : null;
};
const badExtra = (row: ExtraRow) => (row.kind === "OVERTIME" ? !hoursOf(row.hours) : !amountOf(row.amount));

function LineForm({ run, item, onClose }: { run: PayRunDetail; item: PayRunItem; onClose: () => void }) {
  const t = useT();
  const update = useUpdatePayRun(run.id);
  const [days, setDays] = React.useState(() => daysText(item));
  const [rows, setRows] = React.useState<ExtraRow[]>(() =>
    item.extras.map((extra, key) => ({
      key,
      kind: extra.kind,
      label: extra.label ?? "",
      hours: extra.hours ? plain(extra.hours) : "",
      multiplier: extra.multiplier ?? "1.5",
      amount: extra.kind === "OVERTIME" ? "" : extra.amount,
    })),
  );
  const nextKey = React.useRef(item.extras.length);
  const [tried, setTried] = React.useState(false);
  const change = (key: number, patch: Partial<ExtraRow>) => setRows((all) => all.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const add = () => setRows((all) => [...all, { key: nextKey.current++, kind: "OVERTIME", label: "", hours: "", multiplier: "1.5", amount: "" }]);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (badDays(item, days) || rows.some(badExtra)) return;
    const extras = rows.map((row) => ({
      kind: row.kind,
      label: row.label.trim() || null,
      ...(row.kind === "OVERTIME" ? { hours: hoursOf(row.hours)!, multiplier: row.multiplier } : { amount: amountOf(row.amount)! }),
    }));
    const items = run.items.map((other) => (other.id === item.id ? { employee_id: item.employee_id, days: days.trim() || null, extras } : lineOf(other)));
    update.mutate({ items, planned_pay_date: run.planned_pay_date, notes: run.notes }, {
      onSuccess: () => {
        toast.success(t("payroll.saved"));
        onClose();
      },
    });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="max-w-[260px]">
        <DaysField item={item} value={days} onChange={setDays} invalid={tried && badDays(item, days)} />
      </div>
      <fieldset className="flex flex-col gap-3 border-t border-[var(--border)] pt-4">
        <legend className="sr-only">{t("payroll.extrasTitle")}</legend>
        <h3 aria-hidden className="text-[13px] font-semibold">{t("payroll.extrasTitle")}</h3>
        {rows.length === 0 ? <p className="text-[13px] text-[var(--muted)]">{t("payroll.extrasEmpty")}</p> : null}
        {rows.map((row, i) => (
          <div key={row.key} role="group" aria-label={`${t("payroll.extrasTitle")} ${i + 1}`} className="grid grid-cols-[1fr_1fr_44px] items-start gap-x-3 gap-y-2 border-b border-[var(--border)] pb-3 min-[560px]:grid-cols-[1.4fr_1fr_1fr_44px]">
            <div className="max-[559.98px]:col-span-2">
              <Field label={t("payroll.extraKind")} htmlFor={`extra-kind-${row.key}`}>
                <Select
                  id={`extra-kind-${row.key}`}
                  value={row.kind}
                  onChange={(kind) => change(row.key, { kind: kind as ExtraKind })}
                  options={EXTRA_KINDS.map((kind) => ({ value: kind, label: t(`payroll.extra_${kind}`) }))}
                />
              </Field>
            </div>
            <Button variant="ghost" className="mt-[22px] h-10 w-10 p-0 min-[560px]:order-last" aria-label={t("payroll.removeExtra", { n: i + 1 })} onClick={() => setRows((all) => all.filter((r) => r.key !== row.key))}>
              <X aria-hidden className="h-4 w-4" />
            </Button>
            {row.kind === "OVERTIME" ? (
              <>
                <Field label={t("payroll.extraHours")} error={tried && badExtra(row) ? t("payroll.badHours") : undefined} htmlFor={`extra-hours-${row.key}`}>
                  <input id={`extra-hours-${row.key}`} inputMode="decimal" className={inputCls} value={row.hours} onChange={(e) => change(row.key, { hours: e.currentTarget.value })} />
                </Field>
                <Field label={t("payroll.extraTimes")} htmlFor={`extra-times-${row.key}`}>
                  <Select
                    id={`extra-times-${row.key}`}
                    value={row.multiplier}
                    onChange={(multiplier) => change(row.key, { multiplier })}
                    options={OVERTIME_TIMES.map((n) => ({ value: n, label: t("payroll.times", { n }) }))}
                  />
                </Field>
              </>
            ) : (
              <>
                <Field label={t("payroll.extraAmount")} error={tried && badExtra(row) ? t("payroll.badAmount") : undefined} htmlFor={`extra-amount-${row.key}`}>
                  <input id={`extra-amount-${row.key}`} inputMode="decimal" placeholder="0.00" className={inputCls} value={row.amount} onChange={(e) => change(row.key, { amount: e.currentTarget.value })} />
                </Field>
                <Field label={t("payroll.extraLabel")} htmlFor={`extra-label-${row.key}`}>
                  <input id={`extra-label-${row.key}`} maxLength={100} className={inputCls} value={row.label} onChange={(e) => change(row.key, { label: e.currentTarget.value })} />
                </Field>
              </>
            )}
            <p className="col-span-full text-[12px] text-[var(--muted)] min-[560px]:order-last">{t(`payroll.extraHint_${row.kind}`)}</p>
          </div>
        ))}
        {rows.length < 20 ? (
          <Button className="self-start" onClick={add}>
            <Plus aria-hidden className="h-4 w-4" />
            {t("payroll.addExtra")}
          </Button>
        ) : null}
      </fieldset>
      <PayrollError error={update.error} />
      <FormButtons busy={update.isPending} onCancel={onClose} />
    </form>
  );
}

function Row({ label, value, minus, strong }: { label: string; value: string; minus?: boolean; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 py-[5px] ${strong ? "border-t border-[var(--border)] font-semibold" : ""}`}>
      <dt className={strong ? undefined : "text-[var(--muted)]"}>{label}</dt>
      <dd className="tnum whitespace-nowrap">{minus && !isZero(value) ? "−" : ""}<MoneyDisplay value={value} /></dd>
    </div>
  );
}

function Working({ item, working: w, onClose }: { item: PayRunItem; working: TaxWorking; onClose: () => void }) {
  const { t, locale } = useI18n();
  const insured = !isZero(item.sso_employee);
  return (
    <div className="flex flex-col gap-4 text-[13px]">
      <section aria-label={t("payroll.workSso")}>
        <h3 className="mb-1 font-semibold">{t("payroll.workSso")}</h3>
        {insured ? (
          <dl>
            <Row label={t("payroll.workSsoBase")} value={item.sso_wage} />
            <Row label={t("payroll.workSsoShop")} value={item.sso_employer} />
            <Row label={t("payroll.workSsoRate", { rate: plain(w.sso_rate) })} value={item.sso_employee} strong />
          </dl>
        ) : (
          <p className="text-[var(--muted)]">{t("payroll.workNotInsured")}</p>
        )}
      </section>
      <section aria-label={t("payroll.colTax")}>
        <h3 className="mb-1 font-semibold">{t("payroll.workTax", { year: locale === "th" ? w.tax_year + 543 : w.tax_year })}</h3>
        <dl>
          <Row label={w.settle ? t("payroll.workActual") : t("payroll.workRegular", { amount: formatMoney(w.regular), n: w.pays })} value={w.year.income} />
          <Row label={t("payroll.workExpenses")} value={w.year.expenses} minus />
          <Row label={t("payroll.workAllowances")} value={w.allowances} minus />
          <Row label={t("payroll.workSsoYear")} value={w.sso_year} minus />
          <Row label={t("payroll.workNet")} value={w.year.net} strong />
          <Row label={t("payroll.workYearTax")} value={w.year.tax} />
          {w.settle ? <Row label={t("payroll.workBefore")} value={w.before.tax} minus /> : <Row label={t("payroll.workPerPay", { n: w.pays })} value={w.tax_regular} />}
          {isZero(item.tax_special) ? null : <Row label={t("payroll.workSpecial")} value={item.tax_special} />}
          <Row label={t("payroll.workResult")} value={item.tax} strong />
        </dl>
        {w.settle ? <p className="mt-2 text-[12px] text-[var(--muted)]">{t("payroll.workSettleHint")}</p> : null}
      </section>
      <Button className="self-end" onClick={onClose}>{t("payroll.close")}</Button>
    </div>
  );
}

/** Both boxes keep the person they were opened for while they close. */
export function LineDialogs({ run, asked, onClose }: {
  run: PayRunDetail;
  asked: { what: "edit" | "working"; id: number; open: boolean };
  onClose: () => void;
}) {
  const t = useT();
  const item = run.items.find((i) => i.id === asked.id);
  const shut = (open: boolean) => (open ? null : onClose());
  if (!item) return null;
  return (
    <>
      <Dialog open={asked.open && asked.what === "edit"} onOpenChange={shut}>
        <DialogContent title={t("payroll.editLineTitle", { name: item.full_name })} className={DIALOG}>
          <LineForm run={run} item={item} onClose={onClose} />
        </DialogContent>
      </Dialog>
      <Dialog open={asked.open && asked.what === "working"} onOpenChange={shut}>
        <DialogContent title={t("payroll.workingTitle", { name: item.full_name })}>
          {item.working ? <Working item={item} working={item.working} onClose={onClose} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
