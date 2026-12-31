"use client";

import * as React from "react";
import { toast } from "sonner";

import { Field, inputCls } from "@/components/invoices/doc-parts";
import { AddressFields } from "@/components/ui/address-fields";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import {
  EMPLOYEE_KINDS,
  PAY_BASES,
  type EmployeeDetail,
  type EmployeeKind,
  type EmployeePayload,
  type EmployeeRate,
  type PayBasis,
  type TaxAllowances,
} from "@/lib/api/schemas/payroll";
import { businessToday } from "@/lib/business-date";
import { addMonths } from "@/lib/date-text";
import { isZero } from "@/lib/decimal";
import { useT } from "@/lib/i18n/client";
import { useSaveEmployee, useSavePayRate } from "@/lib/query/payroll";
import { useUsers } from "@/lib/query/users";
import { ADDRESS_PART_NAMES, addressPartsToForm, toAsciiDigits, type AddressPartsValue } from "@/lib/thai-address";
import { cleanTaxId, isValidThaiTaxId } from "@/lib/thai-tax-id";
import { MonthSelect, PayrollError } from "./payroll-parts";

export const DIALOG = "w-[min(620px,94vw)]";

/** "30,000" and " 30000.5 " → what the API takes, or null when it is not an amount above 0. */
export function amountOf(text: string): string | null {
  const value = text.replace(/[,\s]/g, "");
  return /^\d{1,12}(\.\d{1,2})?$/.test(value) && !isZero(value) ? value : null;
}

const TEXTS = ["title", "first_name", "last_name", "nickname", "national_id", "position", "phone", "bank_name", "bank_account_no", "notes"] as const;
type TextField = (typeof TEXTS)[number];
/** Who is claimed for on form L.Y.01, and how many at most. */
export const ALLOWED = { spouse: 1, children: 20, children_double: 20, parents: 4, disabled: 20 } as const;
export type Counted = keyof typeof ALLOWED;
export const COUNTED = Object.keys(ALLOWED) as Counted[];
type Values = Record<TextField | Counted | "other_amount", string> & {
  address: AddressPartsValue;
  sso_insured: boolean;
  kind: EmployeeKind;
  start_date: string;
  end_date: string;
  user_id: string;
  pay_basis: PayBasis;
  amount: string;
};

function startValues(employee: EmployeeDetail | null, kind: EmployeeKind): Values {
  return {
    ...(Object.fromEntries(TEXTS.map((name) => [name, employee?.[name] ?? ""])) as Record<TextField, string>),
    ...(Object.fromEntries(COUNTED.map((name) => [name, String(employee?.tax_allowances[name] || "")])) as Record<Counted, string>),
    other_amount: isZero(employee?.tax_allowances.other_amount ?? "0") ? "" : employee!.tax_allowances.other_amount!,
    address: addressPartsToForm(employee?.address_parts),
    sso_insured: employee?.sso_insured ?? true,
    kind: employee?.kind ?? kind,
    start_date: employee?.start_date ?? "",
    end_date: employee?.end_date ?? "",
    user_id: employee?.user_id ? String(employee.user_id) : "",
    pay_basis: "MONTHLY",
    amount: "",
  };
}

type Problem = "required" | "badPostalCode" | "badNationalId" | "badAmount" | "badAccount" | "endBeforeStart" | "badCount";

const postalCode = (v: Values) => toAsciiDigits(v.address.postal_code.trim());
const counted = (text: string, max: number) => /^\d{0,2}$/.test(text.trim()) && Number(text) <= max;

export function employeeProblems(v: Values, isNew: boolean): Partial<Record<keyof Values, Problem>> {
  const id = cleanTaxId(v.national_id);
  return {
    ...(v.first_name.trim() ? {} : { first_name: "required" }),
    ...(v.last_name.trim() ? {} : { last_name: "required" }),
    ...(v.start_date ? {} : { start_date: "required" }),
    ...(v.end_date && v.start_date && v.end_date < v.start_date ? { end_date: "endBeforeStart" } : {}),
    ...(id && !isValidThaiTaxId(id) ? { national_id: "badNationalId" } : {}),
    ...(/^[\d -]*$/.test(v.bank_account_no.trim()) ? {} : { bank_account_no: "badAccount" }),
    ...(v.kind === "EMPLOYEE" ? Object.fromEntries(COUNTED.filter((name) => !counted(v[name], ALLOWED[name])).map((name) => [name, "badCount"])) : {}),
    ...(v.kind === "EMPLOYEE" && v.other_amount.trim() && !amountOf(v.other_amount) && !/^0*(\.0*)?$/.test(v.other_amount.trim()) ? { other_amount: "badAmount" } : {}),
    ...(/^(\d{5})?$/.test(postalCode(v)) ? {} : { address: "badPostalCode" }),
    ...(isNew && !amountOf(v.amount) ? { amount: "badAmount" } : {}),
  };
}

function payloadOf(v: Values, isNew: boolean): EmployeePayload {
  const text = (name: TextField) => v[name].trim() || null;
  const staff = v.kind === "EMPLOYEE";
  const claimed = Object.fromEntries(COUNTED.map((name) => [name, Number(v[name])]).filter(([, n]) => n)) as TaxAllowances;
  return {
    kind: v.kind,
    title: text("title"),
    first_name: v.first_name.trim(),
    last_name: v.last_name.trim(),
    nickname: text("nickname"),
    national_id: cleanTaxId(v.national_id),
    position: text("position"),
    start_date: v.start_date,
    end_date: v.end_date || null,
    phone: text("phone"),
    address_parts: { ...Object.fromEntries(ADDRESS_PART_NAMES.map((name) => [name, v.address[name].trim()]).filter(([, part]) => part)), ...(postalCode(v) ? { postal_code: postalCode(v) } : {}) },
    bank_name: text("bank_name"),
    bank_account_no: text("bank_account_no"),
    user_id: v.user_id ? Number(v.user_id) : null,
    // neither is about the owner
    sso_insured: staff && v.sso_insured,
    tax_allowances: staff ? { ...claimed, ...(amountOf(v.other_amount) ? { other_amount: amountOf(v.other_amount)! } : {}) } : {},
    notes: text("notes"),
    ...(isNew ? { pay_basis: v.pay_basis, amount: amountOf(v.amount)! } : {}),
  };
}

function Buttons({ busy, blocked = false, onCancel, label }: { busy: boolean; /** Nothing to send yet. */ blocked?: boolean; onCancel: () => void; label?: string }) {
  const t = useT();
  return (
    <div className="flex justify-end gap-2">
      <Button variant="ghost" onClick={onCancel}>{t("payroll.cancel")}</Button>
      <Button type="submit" variant="primary" disabled={busy || blocked}>{busy ? t("payroll.saving") : (label ?? t("payroll.save"))}</Button>
    </div>
  );
}

function BasisAndAmount({ basis, amount, error, onBasis, onAmount }: {
  basis: PayBasis;
  amount: string;
  error?: string;
  onBasis: (basis: PayBasis) => void;
  onAmount: (amount: string) => void;
}) {
  const t = useT();
  return (
    <>
      <Field label={t("payroll.colBasis")} htmlFor="emp-basis">
        <Select id="emp-basis" value={basis} onChange={(v) => onBasis(v as PayBasis)} options={PAY_BASES.map((b) => ({ value: b, label: t(`payroll.basis_${b}`) }))} />
      </Field>
      <Field label={t(`payroll.amount_${basis}`)} error={error} htmlFor="emp-amount">
        <input id="emp-amount" inputMode="decimal" placeholder="0.00" aria-invalid={!!error} className={inputCls} value={amount} onChange={(e) => onAmount(e.currentTarget.value)} />
      </Field>
    </>
  );
}

function EmployeeForm({ employee, kind, onClose, onSaved }: {
  employee: EmployeeDetail | null;
  kind: EmployeeKind;
  onClose: () => void;
  onSaved?: (saved: EmployeeDetail) => void;
}) {
  const t = useT();
  const save = useSaveEmployee();
  const users = useUsers();
  const isNew = employee === null;
  const [values, setValues] = React.useState(() => startValues(employee, kind));
  const [tried, setTried] = React.useState(false);
  const problems = employeeProblems(values, isNew);
  const set = <K extends keyof Values>(name: K, value: Values[K]) => setValues((v) => ({ ...v, [name]: value }));
  const errorOf = (name: keyof Values) => (tried && problems[name] ? t(`payroll.${problems[name]}`, { max: ALLOWED[name as Counted] ?? 0 }) : undefined);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (Object.keys(problems).length) return;
    save.mutate(
      { id: employee?.id ?? null, payload: payloadOf(values, isNew) },
      {
        onSuccess: (saved) => {
          toast.success(isNew ? t("payroll.added", { name: saved.full_name }) : t("payroll.saved"));
          onClose();
          onSaved?.(saved);
        },
      },
    );
  };
  const text = (name: TextField | Counted | "other_amount", label: string, max: number, extra?: React.InputHTMLAttributes<HTMLInputElement>) => (
    <Field label={label} error={errorOf(name)} htmlFor={`emp-${name}`}>
      <input
        id={`emp-${name}`}
        autoComplete="off"
        maxLength={max}
        aria-invalid={!!errorOf(name)}
        className={inputCls}
        value={values[name]}
        onChange={(e) => set(name, e.currentTarget.value)}
        {...extra}
      />
    </Field>
  );
  const two = "grid grid-cols-1 gap-3 min-[560px]:grid-cols-2";
  const start = (
    <Field label={t("payroll.startDate")} error={errorOf("start_date")} htmlFor="emp-start">
      <DateInput id="emp-start" value={values.start_date} onChange={(v) => set("start_date", v)} invalid={!!errorOf("start_date")} />
    </Field>
  );
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <Field
        label={t("payroll.kind")}
        hint={t(employee?.kind_locked ? "payroll.kindLocked" : values.kind === "OWNER" ? "payroll.kindOwnerHint" : "payroll.kindEmployeeHint")}
        htmlFor="emp-kind"
      >
        <Select
          id="emp-kind"
          value={values.kind}
          onChange={(v) => set("kind", v as EmployeeKind)}
          disabled={employee?.kind_locked}
          options={EMPLOYEE_KINDS.map((k) => ({ value: k, label: t(`payroll.kind_${k}`) }))}
        />
      </Field>
      <div className={two}>
        {text("first_name", t("payroll.firstName"), 100)}
        {text("last_name", t("payroll.lastName"), 100)}
        {start}
        {isNew ? (
          text("position", t("payroll.position"), 100)
        ) : (
          <Field label={t("payroll.endDate")} hint={t("payroll.endDateHint")} error={errorOf("end_date")} htmlFor="emp-end">
            <DateInput id="emp-end" value={values.end_date} onChange={(v) => set("end_date", v)} min={values.start_date || undefined} invalid={!!errorOf("end_date")} />
          </Field>
        )}
        {isNew ? (
          <BasisAndAmount basis={values.pay_basis} amount={values.amount} error={errorOf("amount")} onBasis={(v) => set("pay_basis", v)} onAmount={(v) => set("amount", v)} />
        ) : (
          text("position", t("payroll.position"), 100)
        )}
      </div>
      {values.kind === "EMPLOYEE" ? (
        <section aria-labelledby="emp-sso-title" className="flex flex-col gap-3 border-t border-[var(--border)] pt-4">
          <h3 id="emp-sso-title" className="text-[13px] font-semibold">{t("payroll.ssoTitle")}</h3>
          <label className="flex items-start gap-3 text-[13px]">
            <input type="checkbox" className="mt-[3px] h-4 w-4" checked={values.sso_insured} onChange={(e) => set("sso_insured", e.currentTarget.checked)} />
            <span>
              <span className="font-medium">{t("payroll.ssoInsured")}</span>
              <span className="block text-[12px] text-[var(--muted)]">{t("payroll.ssoInsuredHint")}</span>
            </span>
          </label>
          <div>
            <h4 className="text-[13px] font-medium">{t("payroll.allowancesTitle")}</h4>
            <p className="text-[12px] text-[var(--muted)]">{t("payroll.allowancesHint")}</p>
          </div>
          <div className={two}>
            {COUNTED.map((name) => (
              <React.Fragment key={name}>{text(name, t(`payroll.allow_${name}`), 2, { inputMode: "numeric", placeholder: "0" })}</React.Fragment>
            ))}
            {text("other_amount", t("payroll.allow_other_amount"), 16, { inputMode: "decimal", placeholder: "0.00" })}
          </div>
        </section>
      ) : null}
      <h3 className="border-t border-[var(--border)] pt-4 text-[13px] font-semibold">{t("payroll.moreFields")}</h3>
      <div className={two}>
        {text("national_id", t("payroll.nationalId"), 20, { inputMode: "numeric" })}
        {text("title", t("payroll.personTitle"), 30)}
        {text("nickname", t("payroll.nickname"), 50)}
        {text("phone", t("payroll.phone"), 50, { inputMode: "tel" })}
        {text("bank_name", t("payroll.bankName"), 100)}
        {text("bank_account_no", t("payroll.bankAccount"), 30, { inputMode: "numeric" })}
      </div>
      <AddressFields
        idPrefix="emp-address"
        legend={t("payroll.address")}
        hint={values.kind === "EMPLOYEE" ? t("payroll.addressHint") : undefined}
        style="th"
        value={values.address}
        errors={errorOf("address") ? { postal_code: errorOf("address") } : {}}
        onChange={(next) => set("address", next)}
      />
      <Field label={t("payroll.systemUser")} hint={t("payroll.systemUserHint")} htmlFor="emp-user">
        <Select
          id="emp-user"
          value={values.user_id}
          onChange={(v) => set("user_id", v)}
          options={[{ value: "", label: t("payroll.noUser") }, ...(users.data ?? []).map((u) => ({ value: String(u.id), label: u.username }))]}
        />
      </Field>
      {text("notes", t("payroll.notes"), 2000)}
      <PayrollError error={save.error} />
      <Buttons busy={save.isPending} onCancel={onClose} />
    </form>
  );
}

/** Add someone (with their first rate), or change what is written about them. */
export function EmployeeDialog({ open, employee, kind = "EMPLOYEE", onClose, onSaved }: {
  open: boolean;
  employee: EmployeeDetail | null;
  /** what a new person starts as */
  kind?: EmployeeKind;
  onClose: () => void;
  onSaved?: (saved: EmployeeDetail) => void;
}) {
  const t = useT();
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent title={employee ? t("payroll.editTitle", { name: employee.full_name }) : t("payroll.addTitle")} className={DIALOG}>
        <EmployeeForm employee={employee} kind={kind} onClose={onClose} onSaved={onSaved} />
      </DialogContent>
    </Dialog>
  );
}

function RateForm({ employee, rate, onClose }: { employee: EmployeeDetail; rate: EmployeeRate | null; onClose: () => void }) {
  const t = useT();
  const save = useSavePayRate(employee.id);
  const thisMonth = `${businessToday().slice(0, 8)}01`;
  const [month, setMonth] = React.useState(rate?.effective_from ?? thisMonth);
  const [basis, setBasis] = React.useState<PayBasis>(rate?.pay_basis ?? employee.current_rate?.pay_basis ?? "MONTHLY");
  const [amount, setAmount] = React.useState(rate?.amount ?? "");
  const [tried, setTried] = React.useState(false);
  const value = amountOf(amount);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!value) return;
    save.mutate({ effective_from: month, pay_basis: basis, amount: value }, {
      onSuccess: () => {
        toast.success(t("payroll.saved"));
        onClose();
      },
    });
  };
  const start = `${employee.start_date.slice(0, 8)}01`;
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <Field label={t("payroll.rateFrom")} htmlFor="rate-month">
        <MonthSelect id="rate-month" value={month} onChange={setMonth} from={start} to={addMonths(thisMonth > start ? thisMonth : start, 12)} disabled={rate !== null} />
      </Field>
      <BasisAndAmount basis={basis} amount={amount} error={tried && !value ? t("payroll.badAmount") : undefined} onBasis={setBasis} onAmount={setAmount} />
      <PayrollError error={save.error} />
      <Buttons busy={save.isPending} onCancel={onClose} />
    </form>
  );
}

/** A new rate from a month on, or the correction of one. */
export function RateDialog({ open, employee, rate, onClose }: { open: boolean; employee: EmployeeDetail; rate: EmployeeRate | null; onClose: () => void }) {
  const t = useT();
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent title={t(rate ? "payroll.correctRateTitle" : "payroll.newRateTitle")} description={t("payroll.ratesHint")}>
        <RateForm employee={employee} rate={rate} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}

export { Buttons as FormButtons };
