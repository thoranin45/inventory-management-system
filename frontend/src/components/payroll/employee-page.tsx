"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { MoreMenu } from "@/components/document-page/frame";
import { ConfirmAction } from "@/components/invoices/doc-parts";
import { Button } from "@/components/ui/button";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { StatusBadge } from "@/components/ui/status-badge";
import type { EmployeeDetail, EmployeeRate } from "@/lib/api/schemas/payroll";
import { isZero } from "@/lib/decimal";
import { formatDocDate, formatMoney } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { useDeleteEmployee, useDeletePayRate, useEmployee } from "@/lib/query/payroll";
import { COUNTED, EmployeeDialog, RateDialog } from "./employee-form";
import { basisKey, FactGrid, monthText, NUM, Opened, OwnerBadge, PayrollGate, Sheet, SheetPart, SheetTable, TD, TH, usePayrollError, WayBack } from "./payroll-parts";

/** `/employees/{id}`: one person, what they earn from which month, and what they were paid. */
export function EmployeePage({ id }: { id: number }) {
  const t = useT();
  return (
    <PayrollGate title={t("payroll.employeesTitle")}>
      <Person id={id} />
    </PayrollGate>
  );
}

function Person({ id }: { id: number }) {
  const t = useT();
  return (
    <Opened query={useEmployee(id)} href="/employees" list={t("payroll.employeesTitle")}>
      {(employee) => <Loaded e={employee} />}
    </Opened>
  );
}

/** Only the last digits are shown; the whole number is in the form. */
const masked = (id: string | null) => (id ? `x-xxxx-xxxxx-${id.slice(10, 12)}-${id.slice(12)}` : null);

function Loaded({ e }: { e: EmployeeDetail }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const text = usePayrollError();
  const remove = useDeleteEmployee();
  const removeRate = useDeletePayRate(e.id);
  const [editing, setEditing] = React.useState(false);
  const [removing, setRemoving] = React.useState(false);
  const [rate, setRate] = React.useState<{ open: boolean; rate: EmployeeRate | null }>({ open: false, rate: null });
  const [dropping, setDropping] = React.useState<{ open: boolean; rate: EmployeeRate | null }>({ open: false, rate: null });
  const now = e.current_rate;
  const other = e.tax_allowances.other_amount;
  const claimed = [
    ...COUNTED.filter((name) => e.tax_allowances[name]).map((name) => `${t(`payroll.allow_${name}`)} ${e.tax_allowances[name]}`),
    ...(other && !isZero(other) ? [`${t("payroll.allow_other_amount")} ${formatMoney(other)}`] : []),
  ];
  return (
    <div className="flex flex-col gap-3">
      <WayBack href="/employees" list={t("payroll.employeesTitle")} here={e.employee_code} />
      <Sheet>
        <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3 px-6 pb-4 pt-5 max-[559.98px]:px-4">
          <div className="min-w-0">
            <p className="text-[13px] text-[var(--muted)]"><span className="mono">{e.employee_code}</span>{e.position ? ` · ${e.position}` : ""}</p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="text-[24px] font-semibold tracking-[-0.01em]">{e.full_name}</h1>
              <OwnerBadge kind={e.kind} />
              <StatusBadge tone={e.is_active ? "success" : "neutral"} label={t(e.is_active ? "payroll.working" : "payroll.left")} />
            </div>
          </div>
          <div className="ml-auto text-right">
            <div className="text-[12px] text-[var(--muted)]">{t("payroll.currentRate")}{now ? ` · ${t(basisKey(now.pay_basis))}` : ""}</div>
            <div className="tnum text-[24px] font-semibold tracking-[-0.01em]"><MoneyDisplay value={now?.amount} /></div>
          </div>
        </header>
        <SheetPart
          title={t("payroll.details")}
          action={
            <div className="flex gap-2">
              <MoreMenu
                entries={[{
                  label: t("payroll.remove"),
                  icon: Trash2,
                  danger: true,
                  onSelect: () => setRemoving(true),
                  blocked: e.can_delete ? undefined : t("payroll.removeBlocked"),
                }]}
              />
              <Button className="h-10" onClick={() => setEditing(true)}>
                <Pencil aria-hidden className="h-4 w-4" />
                {t("payroll.edit")}
              </Button>
            </div>
          }
        >
          <FactGrid
            facts={[
              { label: t("payroll.kind"), value: t(`payroll.kind_${e.kind}`) },
              { label: t("payroll.nickname"), value: e.nickname },
              { label: t("payroll.startDate"), value: formatDocDate(e.start_date, locale) },
              { label: t("payroll.endDate"), value: e.end_date && formatDocDate(e.end_date, locale) },
              { label: t("payroll.nationalId"), value: masked(e.national_id) },
              { label: t("payroll.phone"), value: e.phone },
              { label: t("payroll.bankAccount"), value: [e.bank_name, e.bank_account_no].filter(Boolean).join(" ") },
              { label: t("payroll.systemUser"), value: e.username },
              { label: t("payroll.address"), value: e.address },
              { label: t("payroll.ssoTitle"), value: e.kind === "EMPLOYEE" ? t(e.sso_insured ? "payroll.insuredYes" : "payroll.insuredNo") : null },
              { label: t("payroll.allowancesTitle"), value: e.kind === "EMPLOYEE" ? claimed.join(", ") || t("payroll.allowNone") : null },
              { label: t("payroll.notes"), value: e.notes },
            ]}
          />
        </SheetPart>
        <SheetPart
          title={t("payroll.ratesTitle")}
          hint={t("payroll.ratesHint")}
          action={<Button variant="primary" className="h-10" onClick={() => setRate({ open: true, rate: null })}>{t("payroll.newRate")}</Button>}
        >
          <SheetTable label={t("payroll.ratesTitle")}>
            <thead>
              <tr>
                <th scope="col" className={TH}>{t("payroll.rateFrom")}</th>
                <th scope="col" className={TH}>{t("payroll.colBasis")}</th>
                <th scope="col" className={`${TH} text-right`}>{t("payroll.colRate")}</th>
                <th scope="col" className={TH}><span className="sr-only">{t("payroll.correct")}</span></th>
              </tr>
            </thead>
            <tbody>
              {e.rates.map((r) => (
                <tr key={r.id}>
                  <td className={TD}>{monthText(r.effective_from, locale)}</td>
                  <td className={TD}>{t(basisKey(r.pay_basis))}</td>
                  <td className={NUM}><MoneyDisplay value={r.amount} /></td>
                  <td className={`${TD} text-right`}>
                    {r.can_correct ? (
                      <span className="inline-flex gap-1">
                        <Button size="sm" variant="ghost" onClick={() => setRate({ open: true, rate: r })}>{t("payroll.correct")}</Button>
                        {r.can_remove && e.rates.length > 1 ? (
                          <Button size="sm" variant="ghost" onClick={() => setDropping({ open: true, rate: r })}>{t("payroll.delete")}</Button>
                        ) : null}
                      </span>
                    ) : (
                      <span className="text-[12px] text-[var(--muted)]">{t("payroll.rateUsed")}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </SheetTable>
        </SheetPart>
        <SheetPart title={t("payroll.paymentsTitle")}>
          {e.payments.length === 0 ? (
            <p className="text-[13px] text-[var(--muted)]">{t("payroll.paymentsEmpty")}</p>
          ) : (
            <SheetTable label={t("payroll.paymentsTitle")}>
              <thead>
                <tr>
                  <th scope="col" className={TH}>{t("payroll.colMonth")}</th>
                  <th scope="col" className={TH}>{t("payroll.colNumber")}</th>
                  <th scope="col" className={TH}>{t("payroll.colPayDate")}</th>
                  <th scope="col" className={`${TH} text-right`}>{t("payroll.colNetPay")}</th>
                </tr>
              </thead>
              <tbody>
                {e.payments.map((p) => (
                  <tr key={p.item_id}>
                    <td className={TD}>{monthText(p.period_month, locale)}</td>
                    <td className={TD}>
                      <Link href={`/payroll/${p.pay_run_id}`} className="mono font-medium text-[var(--accent)] underline-offset-2 hover:underline">{p.run_number}</Link>
                    </td>
                    <td className={TD}>{formatDocDate(p.pay_date, locale)}</td>
                    <td className={NUM}><MoneyDisplay value={p.net} /></td>
                  </tr>
                ))}
              </tbody>
            </SheetTable>
          )}
        </SheetPart>
      </Sheet>

      <EmployeeDialog open={editing} employee={e} onClose={() => setEditing(false)} />
      <RateDialog {...rate} employee={e} onClose={() => setRate((r) => ({ ...r, open: false }))} />
      <ConfirmAction
        open={removing}
        onOpenChange={setRemoving}
        title={t("payroll.removeTitle", { name: e.full_name })}
        body={t("payroll.removeBody")}
        button={t("payroll.remove")}
        danger
        busy={remove.isPending}
        error={remove.error ? text(remove.error) : null}
        onConfirm={() =>
          remove.mutate(e.id, {
            onSuccess: () => {
              toast.success(t("payroll.removed"));
              router.replace("/employees");
            },
          })
        }
      />
      <ConfirmAction
        open={dropping.open}
        onOpenChange={(open) => setDropping((d) => ({ ...d, open }))}
        title={t("payroll.removeRateTitle", { month: dropping.rate ? monthText(dropping.rate.effective_from, locale) : "" })}
        body={t("payroll.removeRateBody")}
        button={t("payroll.delete")}
        danger
        busy={removeRate.isPending}
        error={removeRate.error ? text(removeRate.error) : null}
        onConfirm={() =>
          removeRate.mutate(dropping.rate!.id, {
            onSuccess: () => {
              toast.success(t("payroll.removed"));
              setDropping((d) => ({ ...d, open: false }));
            },
          })
        }
      />
    </div>
  );
}
