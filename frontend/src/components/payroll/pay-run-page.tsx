"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Ban, Check, Pencil, Trash2, Undo2 } from "lucide-react";
import { toast } from "sonner";

import { MoreMenu, type MenuEntry } from "@/components/document-page/frame";
import { DocPane, OnPage, useDocPane } from "@/components/documents/doc-preview";
import { ConfirmAction, Field, inputCls } from "@/components/invoices/doc-parts";
import { METHOD_LABEL, methodLabel } from "@/components/payments/payment-parts";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Select } from "@/components/ui/select";
import type { PayRunDetail, PayRunItem, PayRunPayment } from "@/lib/api/schemas/payroll";
import { PAYMENT_METHODS } from "@/lib/api/schemas/payments";
import type { PostingRole } from "@/lib/api/schemas/gl";
import { businessToday } from "@/lib/business-date";
import { isZero } from "@/lib/decimal";
import { formatBusinessDateTime, formatDocDate, formatMoney } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { usePostingSetup } from "@/lib/query/gl";
import { useDeletePayRun, usePayRun, usePayRunStep, useUpdatePayRun, type PayRunStep } from "@/lib/query/payroll";
import { cn } from "@/lib/utils";
import { FormButtons } from "./employee-form";
import { badDays, daysMissing, DaysField, daysText, LineDialogs, lineOf, plain } from "./pay-line";
import { basisKey, FactGrid, monthText, NUM, Opened, OwnerBadge, PayrollError, PayrollGate, PayRunBadge, Sheet, SheetPart, SheetTable, TD, TH, usePayrollError, WayBack } from "./payroll-parts";

/** `/payroll/{id}`: one month's pay on one sheet: where it stands, who gets what, and what it does to the books. */
export function PayRunPage({ id }: { id: number }) {
  const t = useT();
  return (
    <PayrollGate title={t("payroll.runsTitle")}>
      <OnPage>
        <Run id={id} />
      </OnPage>
    </PayrollGate>
  );
}

function Run({ id }: { id: number }) {
  const t = useT();
  return (
    <Opened query={usePayRun(id)} href="/payroll" list={t("payroll.runsTitle")}>
      {(run) => <Loaded run={run} />}
    </Opened>
  );
}

type Asked = "confirm" | "void" | "delete";

function Loaded({ run }: { run: PayRunDetail }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const text = usePayrollError();
  const step = usePayRunStep(run.id);
  const remove = useDeletePayRun();
  const [asked, setAsked] = React.useState<{ what: Asked; open: boolean }>({ what: "confirm", open: false });
  const [paying, setPaying] = React.useState(false);
  const [editing, setEditing] = React.useState(false);
  const [line, setLine] = React.useState<{ what: "edit" | "working"; id: number; open: boolean }>({ what: "edit", id: 0, open: false });
  const slips = useDocPane(`pay-run-${run.id}`);
  const number = run.run_number ?? t("payroll.draftNumber");
  const month = monthText(run.period_month, locale);

  const ask = (what: Asked) => {
    step.reset();
    remove.reset();
    setAsked({ what, open: true });
  };
  const close = () => setAsked((a) => ({ ...a, open: false }));
  const go = (json: PayRunStep, done: MessageKey) =>
    step.mutate(json, {
      onSuccess: () => {
        toast.success(t(done));
        close();
      },
    });
  const answer = (reason: string) => {
    if (asked.what === "confirm") go({ step: "confirm", expected_net_total: run.net_total }, "payroll.confirmed");
    else if (asked.what === "void") go({ step: "void", reason }, "payroll.voided");
    else
      remove.mutate(run.id, {
        onSuccess: () => {
          toast.success(t("payroll.removed"));
          router.replace("/payroll");
        },
      });
  };
  const reopen = () => step.mutate({ step: "reopen" }, { onSuccess: () => toast.success(t("payroll.reopened")), onError: (e) => toast.error(text(e).message) });

  const missing = run.items.some(daysMissing);
  const next = {
    DRAFT: t(missing ? "payroll.nextDraftDays" : run.rates_unchecked ? "payroll.nextUnchecked" : "payroll.nextDraft"),
    CONFIRMED: t("payroll.nextConfirmed"),
    PAID: t("payroll.nextPaid", { date: formatDocDate(run.pay_date, locale), method: methodLabel(t, run.method ?? "") }),
    VOID: t("payroll.nextVoid"),
  }[run.status];
  const menu: MenuEntry[] = [
    ...(run.status === "DRAFT" && !missing ? [{ label: t("payroll.editRun"), icon: Pencil, onSelect: () => setEditing(true) }] : []),
    ...(run.status === "CONFIRMED" ? [{ label: t("payroll.reopen"), icon: Undo2, onSelect: reopen }] : []),
    ...(run.status === "DRAFT" && !run.run_number ? [{ label: t("payroll.deleteRun"), icon: Trash2, danger: true, onSelect: () => ask("delete") }] : []),
    ...(run.run_number && run.status !== "VOID" ? [{ label: t("payroll.voidRun"), icon: Ban, danger: true, onSelect: () => ask("void") }] : []),
  ];
  const question = {
    confirm: { title: t("payroll.confirmTitle", { total: formatMoney(run.net_total) }), body: t("payroll.confirmBody"), button: t("payroll.confirm") },
    void: { title: t("payroll.voidTitle", { number }), body: t("payroll.voidBody"), button: t("payroll.voidRun"), danger: true, needsReason: true, reasonLabel: t("payroll.voidReason") },
    delete: { title: t("payroll.deleteRunTitle"), body: t("payroll.deleteRunBody"), button: t("payroll.deleteRun"), danger: true },
  }[asked.what];
  const failed = step.error ?? remove.error;
  const who = (name: string | null | undefined, at: string | null) => (name && at ? `${name} · ${formatBusinessDateTime(at, locale)}` : null);

  return (
    <div className="flex flex-col gap-3">
      <WayBack href="/payroll" list={t("payroll.runsTitle")} here={run.run_number ?? month} />
      <Sheet>
        <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3 px-6 pb-4 pt-5 max-[559.98px]:px-4">
          <div className="min-w-0">
            <p className="text-[13px] text-[var(--muted)]">{t("payroll.runsTitle")}</p>
            <h1 className="text-[24px] font-semibold tracking-[-0.01em]">{month}</h1>
            <p className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--muted)]">
              <span className={run.run_number ? "mono" : undefined}>{number}</span>
              <PayRunBadge status={run.status} />
            </p>
          </div>
          <div className="ml-auto text-right">
            <div className="text-[12px] text-[var(--muted)]">{t(run.status === "PAID" ? "payroll.totalPaid" : "payroll.totalToPay")}</div>
            <div className="tnum text-[26px] font-semibold tracking-[-0.01em]"><MoneyDisplay value={run.net_total} /></div>
          </div>
        </header>
        <div className="flex flex-col gap-4 px-6 py-4 max-[559.98px]:px-4">
          {run.status === "VOID" ? null : <Steps status={run.status} />}
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <p aria-live="polite" className="min-w-0 flex-[1_1_260px] text-[14px] font-medium">
              {next}
              {run.void_reason ? <span className="block text-[13px] font-normal text-[var(--danger)]">{t("payroll.voidedBecause", { reason: run.void_reason })}</span> : null}
            </p>
            <div className="flex flex-wrap items-center gap-2 max-[559.98px]:w-full max-[559.98px]:flex-col-reverse max-[559.98px]:items-stretch">
              <MoreMenu entries={menu} />
              {run.status === "DRAFT" && missing ? <Button variant="primary" className="h-10" onClick={() => setEditing(true)}>{t("payroll.editRun")}</Button> : null}
              {run.status === "DRAFT" && !missing && run.rates_unchecked ? (
                <Button asChild variant="primary" className="h-10"><Link href="/payroll/rates">{t("payroll.goCheck")}</Link></Button>
              ) : null}
              {run.status === "DRAFT" && !missing && !run.rates_unchecked ? <Button variant="primary" className="h-10" onClick={() => ask("confirm")}>{t("payroll.confirm")}</Button> : null}
              {run.status === "CONFIRMED" ? <Button variant="primary" className="h-10" onClick={() => setPaying(true)}>{t("payroll.pay")}</Button> : null}
            </div>
          </div>
        </div>
        <Lines run={run} onSlip={(item) => slips.show(String(item.id))} onLine={(what, item) => setLine({ what, id: item.id, open: true })} />
        {run.status === "VOID" ? null : <Books run={run} />}
        <SheetPart title={t("payroll.details")}>
          <FactGrid
            facts={[
              { label: t("payroll.plannedDate"), value: run.status === "PAID" ? null : formatDocDate(run.planned_pay_date, locale) },
              { label: t("payroll.factMadeBy"), value: who(run.created_by, run.created_at) },
              { label: t("payroll.factConfirmedBy"), value: who(run.confirmed_by, run.confirmed_at) },
              { label: t("payroll.factPaidBy"), value: who(run.paid_by, run.paid_at) },
              { label: t("payments.reference"), value: run.reference },
              { label: t("payroll.notes"), value: run.notes },
            ]}
          />
        </SheetPart>
      </Sheet>

      <DocPane
        id={`slips-${run.id}`}
        pane={slips}
        docs={run.items.map((item) => ({
          key: String(item.id),
          label: item.full_name,
          path: `/api/bff/payroll/runs/${run.id}/items/${item.id}/slip`,
          version: `${run.status} ${item.net} ${item.days} ${run.pay_date} ${JSON.stringify(item.extras)}`,
        }))}
      />
      <ConfirmAction
        {...question}
        open={asked.open}
        onOpenChange={(open) => (open ? null : close())}
        busy={step.isPending || remove.isPending}
        error={failed ? text(failed) : null}
        onConfirm={answer}
      />
      <LineDialogs run={run} asked={line} onClose={() => setLine((l) => ({ ...l, open: false }))} />
      <Dialog open={paying} onOpenChange={setPaying}>
        <DialogContent title={t("payroll.payTitle", { total: formatMoney(run.net_total) })} description={t("payroll.payBody")}>
          <PayForm run={run} onClose={() => setPaying(false)} />
        </DialogContent>
      </Dialog>
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent title={t("payroll.editRunTitle")} className="w-[min(560px,94vw)]">
          <EditRun run={run} onClose={() => setEditing(false)} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

const STEPS: { key: MessageKey; from: PayRunDetail["status"][] }[] = [
  { key: "payroll.stepMake", from: [] },
  { key: "payroll.stepConfirm", from: ["DRAFT"] },
  { key: "payroll.stepPay", from: ["CONFIRMED"] },
];

/** Prepare, check, pay: what is done is ticked, what is on now is blue. */
function Steps({ status }: { status: PayRunDetail["status"] }) {
  const t = useT();
  const now = status === "PAID" ? STEPS.length : STEPS.findIndex((s) => s.from.includes(status));
  return (
    <ol aria-label={t("payroll.steps")} className="flex flex-wrap gap-x-7 gap-y-2">
      {STEPS.map(({ key }, i) => {
        const done = i < now;
        const current = i === now;
        return (
          <li
            key={key}
            aria-current={current ? "step" : undefined}
            className={cn("flex items-center gap-2 text-[13.5px]", done ? "text-[var(--success)]" : current ? "font-semibold text-[var(--accent)]" : "text-[var(--muted)]")}
          >
            <span aria-hidden className="grid h-6 w-6 place-items-center rounded-full border-[1.5px] border-current text-[12px]">
              {done ? <Check strokeWidth={2.5} className="h-[14px] w-[14px]" /> : i + 1}
            </span>
            {t(key)}
            {done ? <span className="sr-only">{t("payroll.stepDone")}</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

function Lines({ run, onSlip, onLine }: {
  run: PayRunDetail;
  onSlip: (item: PayRunItem) => void;
  onLine: (what: "edit" | "working", item: PayRunItem) => void;
}) {
  const t = useT();
  const staff = run.items.some((item) => item.kind !== "OWNER");
  const how = (item: PayRunItem) =>
    item.pay_basis === "DAILY"
      ? t("payroll.perDay", { rate: formatMoney(item.rate), n: plain(item.days ?? "0") })
      : item.days
        ? `${t(basisKey(item.pay_basis))} · ${t("payroll.daysOf30", { n: plain(item.days) })}`
        : t(basisKey(item.pay_basis));
  const right = `${TH} text-right`;
  const sum = (value: string) => <td className="tnum whitespace-nowrap pr-4 pt-3 text-right"><MoneyDisplay value={value} /></td>;
  const taken = (item: PayRunItem, value: string) => (isZero(value) ? <span className="text-[var(--muted)]">{item.kind === "OWNER" ? "—" : formatMoney(value)}</span> : <MoneyDisplay value={value} />);
  return (
    <SheetPart title={t("payroll.linesTitle")}>
      <SheetTable label={t("payroll.linesTitle")} wide={staff}>
        <thead>
          <tr>
            <th scope="col" className={TH}>{t("payroll.colName")}</th>
            <th scope="col" className={right}>{t("payroll.colEarnings")}</th>
            {staff ? (
              <>
                <th scope="col" className={right}>{t("payroll.colSso")}</th>
                <th scope="col" className={right}>{t("payroll.colTax")}</th>
                <th scope="col" className={right}>{t("payroll.colOther")}</th>
              </>
            ) : (
              <th scope="col" className={right}>{t("payroll.colDeductions")}</th>
            )}
            <th scope="col" className={right}>{t("payroll.colNetPay")}</th>
            <th scope="col" className={right}>{t("payroll.colSlip")}</th>
          </tr>
        </thead>
        <tbody>
          {run.items.map((item) => (
            <tr key={item.id}>
              <td className={TD}>
                <span className="flex flex-wrap items-center gap-2 font-medium">{item.full_name}<OwnerBadge kind={item.kind} /></span>
                <span className="block text-[12px] text-[var(--muted)]">
                  {how(item)}
                  {item.bank_account_no ? ` · ${[item.bank_name, item.bank_account_no].filter(Boolean).join(" ")}` : ""}
                </span>
                {item.extras.map((extra, i) => (
                  <span key={i} className="block text-[12px] text-[var(--muted)]">
                    {extra.kind === "OVERTIME"
                      ? t("payroll.overtimeLine", { hours: plain(extra.hours ?? "0"), times: extra.multiplier ?? "" })
                      : (extra.label ?? t(`payroll.extra_${extra.kind}`))}{" "}
                    <span className="tnum">{extra.kind === "ADVANCE" || extra.kind === "DEDUCTION" ? "−" : "+"}{formatMoney(extra.amount)}</span>
                  </span>
                ))}
              </td>
              <td className={NUM}><MoneyDisplay value={item.gross} /></td>
              {staff ? (
                <>
                  <td className={NUM}>{taken(item, item.sso_employee)}</td>
                  <td className={NUM}>
                    {taken(item, item.tax)}
                    {item.working ? (
                      <button type="button" onClick={() => onLine("working", item)} aria-label={t("payroll.workingOf", { name: item.full_name })} className="ml-auto block text-[12px] font-medium text-[var(--accent)] underline-offset-2 hover:underline">
                        {t("payroll.how")}
                      </button>
                    ) : null}
                  </td>
                  <td className={NUM}>{taken(item, item.other_deductions)}</td>
                </>
              ) : (
                <td className={`${NUM} text-[var(--muted)]`}>{t("payroll.none")}</td>
              )}
              <td className={`${NUM} font-semibold`}><MoneyDisplay value={item.net} /></td>
              <td className={`${TD} text-right`}>
                <span className="inline-flex gap-2">
                  {run.status === "DRAFT" && item.kind !== "OWNER" ? (
                    <Button size="sm" onClick={() => onLine("edit", item)} aria-label={t("payroll.editLineOf", { name: item.full_name })}>{t("payroll.editLine")}</Button>
                  ) : null}
                  <Button size="sm" onClick={() => onSlip(item)} aria-label={t("payroll.slipOf", { name: item.full_name })}>{t("payroll.openSlip")}</Button>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot className="font-semibold">
          <tr>
            <th scope="row" className="pr-4 pt-3 text-left">{t("payroll.total", { n: run.items.length })}</th>
            {sum(run.gross_total)}
            {staff ? (
              <>
                {sum(run.sso_employee_total)}
                {sum(run.tax_total)}
                {sum(run.other_total)}
              </>
            ) : (
              <td />
            )}
            {sum(run.net_total)}
            <td />
          </tr>
        </tfoot>
      </SheetTable>
    </SheetPart>
  );
}

/** What it does to the books: the owner's part lowers their equity, wages are a cost, what is withheld is owed. */
function Books({ run }: { run: PayRunDetail }) {
  const t = useT();
  const setup = usePostingSetup();
  const paid = run.status === "PAID";
  const entry = run.ledger?.journal_entry_id ? run.ledger : null;
  const waiting = paid && !entry && run.ledger !== null;
  const link = entry ? `/journal?open=${entry.journal_entry_id}` : waiting ? "/journal" : null;
  const name = (line: PayRunDetail["entry_lines"][number]) =>
    line.role === "BANK_TRANSFER" && !run.method ? t("payroll.moneyAccount") : t(`posting.role_${line.role as PostingRole}`);
  return (
    <SheetPart
      title={t(entry ? "payroll.ledgerDone" : paid ? "payroll.ledgerTitle" : "payroll.ledgerNext")}
      hint={waiting ? t("payroll.ledgerWaiting") : !entry && setup.data?.enabled === false ? t("payroll.ledgerOff") : undefined}
      action={
        link ? (
          <Link href={link} className="text-[13px] font-medium text-[var(--accent)] underline-offset-2 hover:underline">
            {entry ? t("payroll.openJournal", { number: entry.entry_number ?? "" }) : t("payroll.seeWaiting")}
          </Link>
        ) : null
      }
    >
      <SheetTable label={t("payroll.ledgerTitle")}>
        <thead>
          <tr>
            <th scope="col" className={TH}>{t("payroll.colAccount")}</th>
            <th scope="col" className={`${TH} text-right`}>{t("payroll.colDebit")}</th>
            <th scope="col" className={`${TH} text-right`}>{t("payroll.colCredit")}</th>
          </tr>
        </thead>
        <tbody>
          {run.entry_lines.map((line) => (
            <tr key={line.role}>
              <td className={TD}>
                {name(line)}
                {line.role === "OWNER_DRAWINGS" ? <span className="block text-[12px] text-[var(--muted)]">{t("payroll.drawingsHint")}</span> : null}
              </td>
              <td className={NUM}>{isZero(line.debit) ? null : <MoneyDisplay value={line.debit} />}</td>
              <td className={NUM}>{isZero(line.credit) ? null : <MoneyDisplay value={line.credit} />}</td>
            </tr>
          ))}
        </tbody>
        <tfoot className="font-semibold">
          <tr>
            <th scope="row" className="pt-3 text-left">{t("payroll.sum")}</th>
            <td className="tnum pr-4 pt-3 text-right"><MoneyDisplay value={run.entry_total} /></td>
            <td className="tnum pt-3 text-right"><MoneyDisplay value={run.entry_total} /></td>
          </tr>
        </tfoot>
      </SheetTable>
    </SheetPart>
  );
}

function PayForm({ run, onClose }: { run: PayRunDetail; onClose: () => void }) {
  const t = useT();
  const step = usePayRunStep(run.id);
  const today = businessToday();
  const [payment, setPayment] = React.useState<PayRunPayment>({ pay_date: today, method: "TRANSFER", reference: null });
  const [tried, setTried] = React.useState(false);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!payment.pay_date) return;
    step.mutate({ step: "pay", ...payment, reference: payment.reference?.trim() || null, expected_net_total: run.net_total }, {
      onSuccess: () => {
        toast.success(t("payroll.paid"));
        onClose();
      },
    });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t("payroll.payDate")} error={tried && !payment.pay_date ? t("payroll.required") : undefined} htmlFor="pay-date">
          <DateInput id="pay-date" value={payment.pay_date} onChange={(pay_date) => setPayment((p) => ({ ...p, pay_date }))} min={run.period_month} max={today} />
        </Field>
        <Field label={t("payments.method")} htmlFor="pay-method">
          <Select
            id="pay-method"
            value={payment.method}
            onChange={(method) => setPayment((p) => ({ ...p, method: method as PayRunPayment["method"] }))}
            options={PAYMENT_METHODS.map((m) => ({ value: m, label: t(METHOD_LABEL[m]) }))}
          />
        </Field>
      </div>
      <Field label={t("payments.reference")} hint={t("payments.referenceHint")} htmlFor="pay-ref">
        <input id="pay-ref" className={inputCls} maxLength={100} value={payment.reference ?? ""} onChange={(e) => { const reference = e.currentTarget.value; setPayment((p) => ({ ...p, reference })); }} />
      </Field>
      <PayrollError error={step.error} />
      <FormButtons busy={step.isPending} onCancel={onClose} label={t("payroll.pay")} />
    </form>
  );
}

/** Who stays in the draft, their days, and when it will be paid. */
function EditRun({ run, onClose }: { run: PayRunDetail; onClose: () => void }) {
  const t = useT();
  const update = useUpdatePayRun(run.id);
  const [lines, setLines] = React.useState(() => run.items.map((item) => ({ item, keep: true, days: daysText(item) })));
  const [planned, setPlanned] = React.useState(run.planned_pay_date);
  const [notes, setNotes] = React.useState(run.notes ?? "");
  const [tried, setTried] = React.useState(false);
  const bad = ({ item, keep, days }: (typeof lines)[number]) => keep && badDays(item, days);
  const kept = lines.filter((l) => l.keep);
  const change = (id: number, patch: { keep?: boolean; days?: string }) => setLines((all) => all.map((l) => (l.item.id === id ? { ...l, ...patch } : l)));
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (kept.length === 0 || !planned || lines.some(bad)) return;
    const items = kept.map((l) => ({ ...lineOf(l.item), days: l.days.trim() || null }));
    update.mutate({ items, planned_pay_date: planned, notes: notes.trim() || null }, {
      onSuccess: () => {
        toast.success(t("payroll.saved"));
        onClose();
      },
    });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      {lines.map((line) => {
        const { item, keep, days } = line;
        return (
          <div key={item.id} className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
            <label className="flex min-h-11 items-center gap-3 text-[13px] font-medium">
              <input type="checkbox" className="h-4 w-4" checked={keep} onChange={(e) => change(item.id, { keep: e.currentTarget.checked })} />
              {item.full_name}
            </label>
            <div className="w-[190px]">
              <DaysField item={item} value={days} onChange={(value) => change(item.id, { days: value })} invalid={tried && bad(line)} disabled={!keep} />
            </div>
          </div>
        );
      })}
      {kept.length === 0 ? <p role="alert" className="text-[12px] text-[var(--danger)]">{t("payroll.atLeastOne")}</p> : null}
      <div className="max-w-[260px]">
        <Field label={t("payroll.plannedDate")} hint={t("payroll.plannedHint")} error={tried && !planned ? t("payroll.required") : undefined} htmlFor="run-planned">
          <DateInput id="run-planned" value={planned} onChange={setPlanned} min={run.period_month} />
        </Field>
      </div>
      <Field label={t("payroll.notes")} htmlFor="run-notes">
        <textarea id="run-notes" className={`${inputCls} min-h-[64px] py-2`} maxLength={2000} value={notes} onChange={(e) => setNotes(e.currentTarget.value)} />
      </Field>
      <PayrollError error={update.error} />
      <FormButtons busy={update.isPending} onCancel={onClose} />
    </form>
  );
}
