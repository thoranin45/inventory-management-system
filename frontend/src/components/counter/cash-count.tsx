"use client";

import * as React from "react";

import { countedCash, MONEY } from "@/lib/counter-bill";
import { multiplyDecimals } from "@/lib/decimal";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { MoneyField } from "./fields";
import { baht } from "./parts";

const KINDS = [
  { key: "counter.notes", money: MONEY.slice(0, 5) },
  { key: "counter.coins", money: MONEY.slice(5) },
] as const;

/** What is in the drawer: the total as typed, or added up from the notes and coins. */
export function CashCount({ label, value, onValue }: { label: string; value: string; onValue: (value: string) => void }) {
  const t = useT();
  const [pieces, setPieces] = React.useState<Partial<Record<string, string>>>({});
  const put = (money: string, count: string) => {
    const next = { ...pieces, [money]: count };
    setPieces(next);
    onValue(Object.values(next).some(Boolean) ? countedCash(next) : "");
  };
  /** Enter goes down the list, as one counts */
  const onEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const fields = [...(e.currentTarget.closest("[data-count]")?.querySelectorAll("input") ?? [])];
    fields[fields.indexOf(e.currentTarget) + 1]?.focus();
  };
  return (
    <div data-count className="flex flex-col gap-3">
      <MoneyField label={label} value={value} onValue={(v) => { setPieces({}); onValue(v); }} onKeyDown={onEnter} />
      <p className="text-[0.9375rem] text-[var(--muted)]">{t("counter.countLede")}</p>
      <div className="grid grid-cols-2 gap-x-6 max-[479.98px]:grid-cols-1">
        {KINDS.map(({ key, money }) => (
          <section key={key} aria-label={t(key)}>
            <h4 className="pb-1 text-[0.9375rem] font-medium text-[var(--muted)]">{t(key)}</h4>
            {money.map((m) => (
              <div key={m} className="grid grid-cols-[3.25rem_4.5rem_minmax(0,1fr)] items-center gap-2 border-t border-[var(--border)] py-1">
                <span className="tnum text-right font-semibold">{Number(m).toLocaleString("en-US", { minimumFractionDigits: m.includes(".") ? 2 : 0 })}</span>
                <input
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="0"
                  aria-label={t("counter.countNote", { what: m })}
                  value={pieces[m] ?? ""}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => {
                    if (/^\d{0,4}$/.test(e.currentTarget.value)) put(m, e.currentTarget.value);
                  }}
                  onKeyDown={onEnter}
                  className="tnum h-10 rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--surface)] text-center text-[1.0625rem] font-medium placeholder:text-[var(--faint)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
                />
                <span className={cn("tnum text-right", pieces[m] ? "" : "text-[var(--faint)]")}>{baht(multiplyDecimals(m, pieces[m] || "0"))}</span>
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
