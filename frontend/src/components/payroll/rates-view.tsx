"use client";

import * as React from "react";
import { Plus, X } from "lucide-react";
import { toast } from "sonner";

import { ConfirmAction, Field, inputCls } from "@/components/invoices/doc-parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { PageHeader } from "@/components/ui/page-header";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import type { RuleSet, RuleSetPayload, SsoRules, TaxRules } from "@/lib/api/schemas/payroll";
import { businessToday } from "@/lib/business-date";
import { addMonths } from "@/lib/date-text";
import { isZero } from "@/lib/decimal";
import { formatDocDate, formatMoney } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { useChangePayrollRules, usePayrollRules } from "@/lib/query/payroll";
import { DIALOG, FormButtons } from "./employee-form";
import { plain } from "./pay-line";
import { FactGrid, MonthSelect, monthText, NUM, PayrollError, PayrollGate, Sheet, SheetPart, SheetTable, TD, TH, usePayrollError } from "./payroll-parts";

/** `/payroll/rates`: the social security and tax rates, each set from a month on, and who checked them. */
export function PayrollRatesView() {
  const t = useT();
  return (
    <PayrollGate title={t("payroll.ratesPageTitle")}>
      <Rates />
    </PayrollGate>
  );
}

type Kind = RuleSet["kind"];
const KINDS: Kind[] = ["SSO", "TAX"];
type Asked = { what: "edit" | "check" | "remove"; kind: Kind; rules: RuleSet | null; open: boolean };

const thisMonth = () => `${businessToday().slice(0, 8)}01`;
/** The set a month goes by: the latest that has started. */
const inUse = (sets: RuleSet[], month: string) => sets.filter((s) => s.effective_from <= month).sort((a, b) => (a.effective_from < b.effective_from ? 1 : -1))[0];

function Rates() {
  const t = useT();
  const query = usePayrollRules();
  const [asked, setAsked] = React.useState<Asked>({ what: "edit", kind: "SSO", rules: null, open: false });
  const ask = (what: Asked["what"], kind: Kind, rules: RuleSet | null) => setAsked({ what, kind, rules, open: true });
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("payroll.ratesPageTitle")} subtitle={t("payroll.ratesPageSubtitle")} />
      {query.data ? (
        <Sheet>
          {KINDS.map((kind) => (
            <KindPart key={kind} kind={kind} sets={query.data.filter((s) => s.kind === kind)} onAsk={(what, rules) => ask(what, kind, rules)} />
          ))}
        </Sheet>
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <LoadingState label={t("payroll.loading")} />
      )}
      {query.data ? <Boxes sets={query.data} asked={asked} onClose={() => setAsked((a) => ({ ...a, open: false }))} /> : null}
    </div>
  );
}

function KindPart({ kind, sets, onAsk }: { kind: Kind; sets: RuleSet[]; onAsk: (what: Asked["what"], rules: RuleSet | null) => void }) {
  const { t, locale } = useI18n();
  const now = inUse(sets, thisMonth());
  const first = [...sets].sort((a, b) => (a.effective_from < b.effective_from ? -1 : 1))[0];
  return (
    <SheetPart
      title={t(`payroll.rules_${kind}`)}
      action={<Button className="h-10" onClick={() => onAsk("edit", null)} aria-label={`${t("payroll.ruleAdd")}: ${t(`payroll.rules_${kind}`)}`}>{t("payroll.ruleAdd")}</Button>}
    >
      <ul className="flex flex-col [&>*+*]:border-t [&>*+*]:border-[var(--border)]">
        {sets.map((set) => {
          const month = monthText(set.effective_from, locale);
          const of = (label: string) => `${label}: ${t(`payroll.rules_${kind}`)} ${month}`;
          return (
            <li key={set.id} className="flex flex-col gap-3 py-4 first:pt-1 last:pb-0">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-[14px] font-semibold">{t("payroll.ruleFrom", { month })}</h3>
                  {set === now ? <StatusBadge tone="info" label={t("payroll.ruleNow")} /> : null}
                  <StatusBadge
                    tone={set.checked_at ? "success" : "warning"}
                    label={set.checked_at ? t("payroll.ruleChecked", { name: set.checked_by_name ?? "", date: formatDocDate(set.checked_at, locale) }) : t("payroll.ruleUnchecked")}
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  {set !== first ? (
                    <Button size="sm" variant="ghost" onClick={() => onAsk("remove", set)} aria-label={of(t("payroll.delete"))}>{t("payroll.delete")}</Button>
                  ) : null}
                  <Button size="sm" onClick={() => onAsk("edit", set)} aria-label={of(t("payroll.ruleEdit"))}>{t("payroll.ruleEdit")}</Button>
                  {set.checked_at ? null : (
                    <Button size="sm" variant={set === now ? "primary" : "secondary"} onClick={() => onAsk("check", set)} aria-label={of(t("payroll.ruleCheck"))}>{t("payroll.ruleCheck")}</Button>
                  )}
                </div>
              </div>
              <Figures rules={set} />
              {set.source ? <p className="text-[12px] text-[var(--muted)] [overflow-wrap:anywhere]">{t("payroll.ruleSource")}: {set.source}</p> : null}
            </li>
          );
        })}
      </ul>
    </SheetPart>
  );
}

const TAX_AMOUNTS = ["expense_max", "personal", "spouse", "child", "child_double", "parent", "disabled"] as const;
const SSO_AMOUNTS = ["min_base", "max_base"] as const;

function Figures({ rules }: { rules: RuleSet }) {
  const t = useT();
  if (rules.kind === "SSO") {
    const { rate, min_base, max_base } = rules.data;
    // for reading only: the server rounds what is withheld
    const most = ((Number(max_base) * Number(rate)) / 100).toFixed(2);
    return (
      <FactGrid
        facts={[
          { label: t("payroll.rule_rate"), value: plain(rate) },
          { label: t("payroll.rule_min_base"), value: formatMoney(min_base) },
          { label: t("payroll.rule_max_base"), value: formatMoney(max_base) },
          { label: t("payroll.ruleSsoMax"), value: formatMoney(most) },
        ]}
      />
    );
  }
  const { data } = rules;
  return (
    <>
      <FactGrid
        facts={[
          { label: t("payroll.rule_expense_percent"), value: plain(data.expense_percent) },
          ...TAX_AMOUNTS.map((name) => ({ label: t(`payroll.rule_${name}`), value: formatMoney(data[name]) })),
        ]}
      />
      <div className="max-w-[420px]">
        <SheetTable label={t("payroll.ruleBrackets")} small>
          <thead>
            <tr>
              <th scope="col" className={`${TH} text-right`}>{t("payroll.ruleOver")}</th>
              <th scope="col" className={`${TH} text-right`}>{t("payroll.rulePercent")}</th>
            </tr>
          </thead>
          <tbody>
            {data.brackets.map((step) => (
              <tr key={step.over}>
                <td className={NUM}><MoneyDisplay value={step.over} /></td>
                <td className={`${TD} tnum text-right`}>{plain(step.percent)}</td>
              </tr>
            ))}
          </tbody>
        </SheetTable>
      </div>
    </>
  );
}

/** What was typed as the API takes it, or null when it is no amount (0 is one) or no percentage. */
const moneyOf = (text: string) => {
  const value = text.replace(/[,\s]/g, "");
  return /^\d{1,12}(\.\d{1,2})?$/.test(value) ? value : null;
};
const percentOf = (text: string) => {
  const value = text.trim();
  return /^\d{1,3}(\.\d{1,2})?$/.test(value) && Number(value) <= 100 ? value : null;
};

type Texts = Record<string, string>;
interface Step { key: number; over: string; percent: string }

function RulesForm({ kind, rules, start, onClose }: { kind: Kind; rules: RuleSet | null; start: RuleSet | undefined; onClose: () => void }) {
  const t = useT();
  const save = useChangePayrollRules();
  const from = rules ?? start; // new rates start as a copy of the latest
  const [month, setMonth] = React.useState(rules?.effective_from ?? thisMonth());
  const [source, setSource] = React.useState(rules?.source ?? "");
  const [texts, setTexts] = React.useState<Texts>(() =>
    Object.fromEntries(Object.entries(from?.data ?? {}).flatMap(([name, value]) => (typeof value === "string" ? [[name, plain(value)]] : []))),
  );
  const [steps, setSteps] = React.useState<Step[]>(() =>
    from?.kind === "TAX" ? from.data.brackets.map((s, key) => ({ key, over: plain(s.over), percent: plain(s.percent) })) : [{ key: 0, over: "0", percent: "0" }],
  );
  const nextKey = React.useRef(steps.length);
  const [tried, setTried] = React.useState(false);

  const percents = kind === "SSO" ? ["rate"] : ["expense_percent"];
  const amounts: readonly string[] = kind === "SSO" ? SSO_AMOUNTS : TAX_AMOUNTS;
  const parsed = Object.fromEntries([
    ...percents.map((name) => [name, percentOf(texts[name] ?? "")]),
    ...amounts.map((name) => [name, moneyOf(texts[name] ?? "")]),
  ]) as Record<string, string | null>;
  const basesTurned = kind === "SSO" && parsed.min_base !== null && parsed.max_base !== null && Number(parsed.min_base) > Number(parsed.max_base);
  const brackets = steps.map((s) => ({ over: moneyOf(s.over), percent: percentOf(s.percent) }));
  const stepsTurned = brackets.every((s) => s.over !== null) && brackets.some((s, i) => (i === 0 ? !isZero(s.over!) : Number(s.over) <= Number(brackets[i - 1].over)));
  const bad = Object.values(parsed).includes(null) || basesTurned || (kind === "TAX" && (stepsTurned || brackets.some((s) => s.over === null || s.percent === null)));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (bad) return;
    const common = { effective_from: month, source: source.trim() || null };
    const payload: RuleSetPayload =
      kind === "SSO" ? { ...common, kind, sso: parsed as unknown as SsoRules } : { ...common, kind, tax: { ...parsed, brackets } as unknown as TaxRules };
    save.mutate({ save: payload }, {
      onSuccess: () => {
        toast.success(t("payroll.saved"));
        onClose();
      },
    });
  };
  const input = (name: string) => {
    const wrong = tried && parsed[name] === null;
    const error = wrong ? t(percents.includes(name) ? "payroll.badPercent" : "payroll.badMoney") : tried && basesTurned && name === "max_base" ? t("payroll.badBases") : undefined;
    return (
      <Field key={name} label={t(`payroll.rule_${name}` as "payroll.rule_rate")} error={error} htmlFor={`rule-${name}`}>
        <input id={`rule-${name}`} inputMode="decimal" aria-invalid={!!error} className={inputCls} value={texts[name] ?? ""} onChange={(e) => { const value = e.currentTarget.value; setTexts((all) => ({ ...all, [name]: value })); }} />
      </Field>
    );
  };
  const step = (key: number, patch: Partial<Step>) => setSteps((all) => all.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <p className="text-[13px] text-[var(--muted)]">{t("payroll.ruleSaveHint")}</p>
      <div className="grid grid-cols-1 gap-3 min-[560px]:grid-cols-2">
        <Field label={t("payroll.rateFrom")} htmlFor="rule-month">
          <MonthSelect id="rule-month" value={month} onChange={setMonth} from={addMonths(thisMonth(), -12)} to={addMonths(thisMonth(), 24)} disabled={rules !== null} />
        </Field>
        {[...percents, ...amounts].map(input)}
      </div>
      {kind === "TAX" ? (
        <fieldset className="flex flex-col gap-2 border-t border-[var(--border)] pt-4">
          <legend className="sr-only">{t("payroll.ruleBrackets")}</legend>
          <div aria-hidden className="grid grid-cols-[1fr_110px_44px] gap-3 text-[12px] font-medium text-[var(--muted)]">
            <span>{t("payroll.ruleOver")}</span>
            <span>{t("payroll.rulePercent")}</span>
          </div>
          {steps.map((s, i) => {
            const name = t("payroll.ruleStep", { n: i + 1 });
            return (
              <div key={s.key} className="grid grid-cols-[1fr_110px_44px] items-center gap-3">
                <input inputMode="decimal" aria-label={`${name}: ${t("payroll.ruleOver")}`} aria-invalid={tried && brackets[i].over === null} className={inputCls} value={s.over} onChange={(e) => step(s.key, { over: e.currentTarget.value })} />
                <input inputMode="decimal" aria-label={`${name}: ${t("payroll.rulePercent")}`} aria-invalid={tried && brackets[i].percent === null} className={inputCls} value={s.percent} onChange={(e) => step(s.key, { percent: e.currentTarget.value })} />
                {i > 0 ? (
                  <Button variant="ghost" className="h-10 w-10 p-0" aria-label={t("payroll.removeExtra", { n: i + 1 })} onClick={() => setSteps((all) => all.filter((x) => x.key !== s.key))}>
                    <X aria-hidden className="h-4 w-4" />
                  </Button>
                ) : null}
              </div>
            );
          })}
          {tried && stepsTurned ? <p role="alert" className="text-[12px] text-[var(--danger)]">{t("payroll.badSteps")}</p> : null}
          {tried && brackets.some((s) => s.over === null) ? <p role="alert" className="text-[12px] text-[var(--danger)]">{t("payroll.badMoney")}</p> : null}
          {tried && brackets.some((s) => s.percent === null) ? <p role="alert" className="text-[12px] text-[var(--danger)]">{t("payroll.badPercent")}</p> : null}
          {steps.length < 20 ? (
            <Button className="self-start" onClick={() => setSteps((all) => [...all, { key: nextKey.current++, over: "", percent: "" }])}>
              <Plus aria-hidden className="h-4 w-4" />
              {t("payroll.addExtra")}
            </Button>
          ) : null}
        </fieldset>
      ) : null}
      <Field label={t("payroll.ruleSource")} htmlFor="rule-source">
        <textarea id="rule-source" maxLength={500} className={`${inputCls} min-h-[64px] py-2`} value={source} onChange={(e) => setSource(e.currentTarget.value)} />
      </Field>
      <PayrollError error={save.error} />
      <FormButtons busy={save.isPending} onCancel={onClose} />
    </form>
  );
}

function CheckForm({ rules, onClose }: { rules: RuleSet; onClose: () => void }) {
  const t = useT();
  const check = useChangePayrollRules();
  const [name, setName] = React.useState("");
  const [tried, setTried] = React.useState(false);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!name.trim()) return;
    check.mutate({ check: rules.id, checked_by_name: name.trim() }, {
      onSuccess: () => {
        toast.success(t("payroll.ruleCheckedDone"));
        onClose();
      },
    });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <Figures rules={rules} />
      <Field label={t("payroll.ruleCheckName")} error={tried && !name.trim() ? t("payroll.required") : undefined} htmlFor="rule-checker">
        <input id="rule-checker" maxLength={100} autoComplete="off" className={inputCls} value={name} onChange={(e) => setName(e.currentTarget.value)} />
      </Field>
      <PayrollError error={check.error} />
      <FormButtons busy={check.isPending} onCancel={onClose} label={t("payroll.ruleCheck")} />
    </form>
  );
}

function Boxes({ sets, asked, onClose }: { sets: RuleSet[]; asked: Asked; onClose: () => void }) {
  const { t, locale } = useI18n();
  const text = usePayrollError();
  const remove = useChangePayrollRules();
  const { kind, rules } = asked;
  const shut = (open: boolean) => (open ? null : onClose());
  const month = rules ? monthText(rules.effective_from, locale) : "";
  const latest = inUse(sets.filter((s) => s.kind === kind), thisMonth());
  return (
    <>
      <Dialog open={asked.open && asked.what === "edit"} onOpenChange={shut}>
        <DialogContent title={t(`payroll.ruleTitle_${kind}`)} className={DIALOG}>
          <RulesForm kind={kind} rules={rules} start={latest} onClose={onClose} />
        </DialogContent>
      </Dialog>
      <Dialog open={asked.open && asked.what === "check"} onOpenChange={shut}>
        <DialogContent title={t("payroll.ruleCheckTitle")} description={t("payroll.ruleCheckBody")} className={DIALOG}>
          {rules ? <CheckForm rules={rules} onClose={onClose} /> : null}
        </DialogContent>
      </Dialog>
      <ConfirmAction
        open={asked.open && asked.what === "remove"}
        onOpenChange={shut}
        title={t("payroll.ruleRemoveTitle", { month })}
        body={t("payroll.ruleRemoveBody")}
        button={t("payroll.delete")}
        danger
        busy={remove.isPending}
        error={remove.error ? text(remove.error) : null}
        onConfirm={() =>
          remove.mutate({ remove: rules!.id }, {
            onSuccess: () => {
              toast.success(t("payroll.removed"));
              onClose();
            },
          })
        }
      />
    </>
  );
}
