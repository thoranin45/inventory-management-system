"use client";

import * as React from "react";
import Link from "next/link";
import { Download, FileText } from "lucide-react";
import { toast } from "sonner";

import { ConfirmAction, Field, inputCls } from "@/components/invoices/doc-parts";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { PageHeader } from "@/components/ui/page-header";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Select } from "@/components/ui/select";
import { Banner, ErrorState, LoadingState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import { bffBinary, openPdf, saveBlob } from "@/lib/api/binary";
import type { Filing, FilingState } from "@/lib/api/schemas/payroll";
import { businessToday } from "@/lib/business-date";
import { isZero } from "@/lib/decimal";
import { formatDocDate, formatMoney } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { useChangePayrollFilings, usePayrollFilings } from "@/lib/query/payroll";
import type { Tone } from "@/lib/status";
import { DIALOG } from "./employee-form";
import { FactGrid, monthText, NUM, PayrollError, PayrollGate, Sheet, SheetPart, SheetTable, TD, TH, usePayrollError } from "./payroll-parts";

/** `/payroll/filings`: what goes to the tax and social security offices, when it is due, and what was sent in. */
export function PayrollFilingsView() {
  const t = useT();
  return (
    <PayrollGate title={t("payroll.formsTitle")}>
      <Filings />
    </PayrollGate>
  );
}

const TONE: Record<FilingState, Tone> = { RUNNING: "neutral", READY: "info", LATE: "danger", SENT: "success", CHANGED: "warning" };
const keyOf = (f: Filing) => `${f.form} ${f.period} ${f.employee_id}`;
const yearText = (year: number, locale: string) => String(locale === "th" ? year + 543 : year);
const isYearly = (f: Filing) => f.form === "PND1A" || f.form === "CERT";

function Filings() {
  const { t, locale } = useI18n();
  const thisYear = Number(businessToday().slice(0, 4));
  const [year, setYear] = React.useState(thisYear);
  const query = usePayrollFilings(year);
  const [asked, setAsked] = React.useState({ key: "", open: false });
  const items = query.data?.items ?? [];
  const opened = items.find((f) => keyOf(f) === asked.key);
  const open = (f: Filing) => setAsked({ key: keyOf(f), open: true });
  const years = Array.from({ length: Math.max(1, thisYear - 2025) }, (_, i) => thisYear - i);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("payroll.formsTitle")}
        subtitle={t("payroll.formsSubtitle")}
        actions={
          <div className="w-[130px]">
            <Select id="forms-year" aria-label={t("payroll.formsYear")} value={String(year)} onChange={(v) => setYear(Number(v))} options={years.map((y) => ({ value: String(y), label: yearText(y, locale) }))} />
          </div>
        }
      />
      {query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : !query.data ? (
        <LoadingState label={t("payroll.loading")} />
      ) : (
        <Sheet>
          <Part title={t("payroll.formsMonthly")} hint={t("payroll.formsMonthlyHint")} rows={items.filter((f) => !isYearly(f)).reverse()} onOpen={open} />
          <Part title={t("payroll.formsYearly")} hint={t("payroll.formsYearlyHint")} rows={items.filter((f) => f.form === "PND1A")} onOpen={open} />
          <Part title={t("payroll.formsCerts")} hint={t("payroll.formsCertsHint")} rows={items.filter((f) => f.form === "CERT")} onOpen={open} />
        </Sheet>
      )}
      <FilingBox filing={opened} open={asked.open} year={year} onClose={() => setAsked((a) => ({ ...a, open: false }))} />
    </div>
  );
}

function useNames(year: number) {
  const { t, locale } = useI18n();
  return {
    form: (f: Filing) => t(`payroll.form_${f.form}`),
    /** the month or year; for a certificate, whose it is */
    period: (f: Filing) => (f.form === "CERT" ? (f.lines[0]?.full_name ?? t("payroll.formNobody")) : isYearly(f) ? yearText(year, locale) : monthText(f.period, locale)),
  };
}

function Part({ title, hint, rows, onOpen }: { title: string; hint: string; rows: Filing[]; onOpen: (f: Filing) => void }) {
  const { t, locale } = useI18n();
  const cert = rows[0]?.form === "CERT";
  const names = useNames(Number(rows[0]?.period.slice(0, 4)));
  const badges = (f: Filing) => (
    <span className="flex flex-wrap gap-1">
      <StatusBadge tone={TONE[f.state]} label={t(cert && f.state === "SENT" ? "payroll.formState_GIVEN" : `payroll.formState_${f.state}`)} />
      {f.problems.length ? <StatusBadge tone="warning" label={t("payroll.formMissing")} /> : null}
    </span>
  );
  const opener = (f: Filing) => (
    <Button size="sm" onClick={() => onOpen(f)} aria-label={`${t("payroll.formOpen")}: ${names.form(f)} ${names.period(f)}`}>{t("payroll.formOpen")}</Button>
  );
  return (
    <SheetPart title={title} hint={hint}>
      {rows.length === 0 ? (
        <p className="text-[13px] text-[var(--muted)]">{t("payroll.formsNone")}</p>
      ) : (
        <>
          {/* on a phone what matters fits: which, by when, how it stands */}
          <ul className="flex flex-col sm:hidden [&>*+*]:border-t [&>*+*]:border-[var(--border)]">
            {rows.map((f) => (
              <li key={keyOf(f)} className="flex items-start justify-between gap-3 py-3 text-[13px]">
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="font-medium">{cert ? names.period(f) : `${names.form(f)} ${names.period(f)}`}</span>
                  <span className="text-[12px] text-[var(--muted)]">
                    {t(cert ? "payroll.formTax" : "payroll.formAmount")} <MoneyDisplay value={f.amount_total} />
                    {f.due_on ? ` · ${t(cert ? "payroll.formGiveBy" : "payroll.formDue")} ${formatDocDate(f.due_on, locale)}` : ""}
                  </span>
                  {badges(f)}
                </div>
                {opener(f)}
              </li>
            ))}
          </ul>
          <div className="hidden sm:block">
            <SheetTable label={title} wide>
              <thead>
                <tr>
                  <th scope="col" className={TH}>{t(cert ? "payroll.colName" : "payroll.formCol")}</th>
                  {cert ? null : <th scope="col" className={TH}>{t("payroll.formPeriod")}</th>}
                  <th scope="col" className={`${TH} text-right`}>{t("payroll.formIncome")}</th>
                  <th scope="col" className={`${TH} text-right`}>{t(cert ? "payroll.formTax" : "payroll.formAmount")}</th>
                  <th scope="col" className={TH}>{t(cert ? "payroll.formGiveBy" : "payroll.formDue")}</th>
                  <th scope="col" className={TH}>{t("payroll.formState")}</th>
                  <th scope="col" className={TH}><span className="sr-only">{t("payroll.formOpen")}</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((f) => (
                  <tr key={keyOf(f)}>
                    <td className={`${TD} font-medium`}>{cert ? names.period(f) : names.form(f)}</td>
                    {cert ? null : <td className={TD}>{names.period(f)}</td>}
                    <td className={NUM}><MoneyDisplay value={f.income_total} /></td>
                    <td className={NUM}><MoneyDisplay value={f.amount_total} /></td>
                    <td className={`${TD} whitespace-nowrap`}>{f.due_on ? formatDocDate(f.due_on, locale) : null}</td>
                    <td className={TD}>{badges(f)}</td>
                    <td className={`${TD} text-right`}>{opener(f)}</td>
                  </tr>
                ))}
              </tbody>
            </SheetTable>
          </div>
        </>
      )}
    </SheetPart>
  );
}

function FilingBox({ filing, open, year, onClose }: { filing: Filing | undefined; open: boolean; year: number; onClose: () => void }) {
  const t = useT();
  const names = useNames(year);
  // one that is gone (its only pay was voided) stays readable while the box closes
  const [last, setLast] = React.useState(filing);
  if (filing && filing !== last) setLast(filing);
  const f = filing ?? last;
  return (
    <Dialog open={open && filing !== undefined} onOpenChange={(next) => (next ? null : onClose())}>
      {f ? (
        <DialogContent title={`${names.form(f)} ${names.period(f)}`} description={t(`payroll.formAbout_${f.form}`)} className={DIALOG}>
          <FilingDetail f={f} onClose={onClose} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function FilingDetail({ f, onClose }: { f: Filing; onClose: () => void }) {
  const { t, locale } = useI18n();
  const text = usePayrollError();
  const cert = f.form === "CERT";
  const sso = f.form === "SSO";
  const [busy, setBusy] = React.useState(false);
  const fetchFile = async () => {
    setBusy(true);
    try {
      if (cert) {
        if (!(await openPdf(`/api/bff/payroll/certificates/${f.period.slice(0, 4)}/${f.employee_id}`))) toast.error(t("payroll.formPopup"));
      } else {
        const { blob, filename } = await bffBinary(`/api/bff/payroll/filings/${f.form}/${f.period}/file`);
        saveBlob(blob, filename ?? f.form);
      }
    } catch (error) {
      toast.error(text(error).message);
    } finally {
      setBusy(false);
    }
  };
  const Icon = cert ? FileText : Download;
  return (
    <div className="flex flex-col gap-4">
      {f.state === "CHANGED" && f.filing ? (
        <Banner tone="warning" title={t("payroll.formChangedTitle")}>
          {t("payroll.formChangedBody", { income: formatMoney(f.filing.income_total), amount: formatMoney(f.filing.amount_total) })}
        </Banner>
      ) : null}
      {f.problems.length ? (
        <Banner tone="warning" title={t("payroll.formProblems")}>
          <ul className="flex flex-col gap-1">
            {f.problems.map((p) => (
              <li key={`${p.code} ${p.employee_id}`}>
                <Link className="font-medium underline underline-offset-2" href={p.employee_id ? `/employees/${p.employee_id}` : "/company-profile"}>
                  {p.name ? `${p.name}: ` : ""}{t(`payroll.formProblem_${p.code}`)}
                </Link>
              </li>
            ))}
          </ul>
        </Banner>
      ) : null}
      {f.lines.length ? (
        <>
          <FactGrid
            facts={[
              { label: t(sso ? "payroll.formWage" : "payroll.formIncome"), value: formatMoney(f.income_total) },
              { label: t(cert ? "payroll.formTax" : "payroll.formAmount"), value: formatMoney(f.amount_total) },
              { label: t(cert ? "payroll.formGiveBy" : "payroll.formDue"), value: f.due_on && formatDocDate(f.due_on, locale) },
              { label: t("payroll.formSso"), value: cert ? formatMoney(f.lines[0].sso_employee) : null },
            ]}
          />
          {cert ? null : (
            <SheetTable label={t("payroll.formPeople")}>
              <thead>
                <tr>
                  <th scope="col" className={TH}>{t("payroll.colName")}</th>
                  {f.form === "PND1" ? <th scope="col" className={TH}>{t("payroll.colPayDate")}</th> : null}
                  <th scope="col" className={`${TH} text-right`}>{t(sso ? "payroll.formWage" : "payroll.formIncome")}</th>
                  <th scope="col" className={`${TH} text-right`}>{t(sso ? "payroll.formSsoStaff" : "payroll.formTax")}</th>
                  {sso ? <th scope="col" className={`${TH} text-right`}>{t("payroll.formSsoShop")}</th> : null}
                </tr>
              </thead>
              <tbody>
                {f.lines.map((line, i) => (
                  <tr key={i}>
                    <td className={TD}>{line.full_name}</td>
                    {f.form === "PND1" ? <td className={`${TD} whitespace-nowrap`}>{formatDocDate(line.paid_on, locale)}</td> : null}
                    <td className={NUM}><MoneyDisplay value={line.income} /></td>
                    <td className={NUM}><MoneyDisplay value={sso ? line.sso_employee : line.tax} /></td>
                    {sso ? <td className={NUM}><MoneyDisplay value={line.sso_employer} /></td> : null}
                  </tr>
                ))}
              </tbody>
            </SheetTable>
          )}
          {f.form === "PND1" && isZero(f.amount_total) ? <p className="text-[12.5px] text-[var(--muted)]">{t("payroll.formNoTax")}</p> : null}
          <div className="flex flex-col items-start gap-1">
            <Button variant={f.over && f.state !== "SENT" && !f.problems.length ? "primary" : "secondary"} className="h-10" onClick={() => void fetchFile()} disabled={busy || f.problems.length > 0}>
              <Icon aria-hidden className="h-4 w-4" />
              {t(cert ? "payroll.formOpenCert" : sso ? "payroll.formGetSheet" : "payroll.formGetFile")}
            </Button>
            <p className="text-[12px] text-[var(--muted)]">{t(cert ? (f.over ? "payroll.formCertSign" : "payroll.formCertDraft") : f.over ? `payroll.formFileHint_${f.form as "PND1"}` : "payroll.formNotOver")}</p>
          </div>
        </>
      ) : (
        <p className="text-[13px] text-[var(--muted)]">{t("payroll.formEmpty")}</p>
      )}
      <SentIn f={f} onClose={onClose} />
    </div>
  );
}

/** Whether, when and with what number it was sent in; the system can't know, so someone says so. */
function SentIn({ f, onClose }: { f: Filing; onClose: () => void }) {
  const { t, locale } = useI18n();
  const text = usePayrollError();
  const change = useChangePayrollFilings(Number(f.period.slice(0, 4)));
  const today = businessToday();
  const [day, setDay] = React.useState(today);
  const [reference, setReference] = React.useState("");
  const [undoing, setUndoing] = React.useState(false);
  const cert = f.form === "CERT";
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    change.mutate(
      { send: { form: f.form, period: f.period, employee_id: f.employee_id, submitted_on: day, reference: reference.trim() || null, expected_total: f.amount_total } },
      {
        onSuccess: () => {
          toast.success(t("payroll.formSaved"));
          onClose();
        },
      },
    );
  };
  return (
    <section className="flex flex-col gap-3 border-t border-[var(--border)] pt-4 empty:hidden">
      {f.filing ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[13px]">
            {t(cert ? "payroll.formGivenOn" : "payroll.formSentOn", { date: formatDocDate(f.filing.submitted_on, locale) })}
            {f.filing.reference ? ` · ${f.filing.reference}` : ""}
          </p>
          <Button size="sm" variant="ghost" onClick={() => setUndoing(true)}>{t("payroll.formUndo")}</Button>
        </div>
      ) : null}
      {f.over && f.state !== "SENT" && f.lines.length ? (
        <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
          <h3 className="text-[13px] font-semibold">{t(cert ? "payroll.formGiveTitle" : f.filing ? "payroll.formAgainTitle" : "payroll.formSendTitle")}</h3>
          <div className="grid grid-cols-1 gap-3 min-[560px]:grid-cols-2">
            <Field label={t(cert ? "payroll.formGiveDay" : "payroll.formSendDay")} htmlFor="form-day">
              <DateInput id="form-day" value={day} onChange={(v) => setDay(v || today)} max={today} />
            </Field>
            {cert ? null : (
              <Field label={t("payroll.formReference")} htmlFor="form-reference">
                <input id="form-reference" maxLength={100} autoComplete="off" className={inputCls} value={reference} onChange={(e) => setReference(e.currentTarget.value)} />
              </Field>
            )}
          </div>
          <PayrollError error={undoing ? null : change.error} />
          <Button type="submit" className="h-10 self-end" disabled={change.isPending}>{change.isPending ? t("payroll.saving") : t(cert ? "payroll.formGiveSave" : "payroll.formSendSave")}</Button>
        </form>
      ) : null}
      <ConfirmAction
        open={undoing}
        onOpenChange={setUndoing}
        title={t("payroll.formUndoTitle")}
        body={t("payroll.formUndoBody")}
        button={t("payroll.formUndo")}
        busy={change.isPending}
        error={change.error ? text(change.error) : null}
        onConfirm={() =>
          change.mutate({ undo: f.filing!.id }, {
            onSuccess: () => {
              toast.success(t("payroll.saved"));
              setUndoing(false);
              onClose();
            },
          })
        }
      />
    </section>
  );
}
