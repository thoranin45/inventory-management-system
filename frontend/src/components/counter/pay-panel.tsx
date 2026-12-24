"use client";

import * as React from "react";
import { UserRound, X } from "lucide-react";

import { QrSvg } from "@/components/company-profile/promptpay-panel";
import { CASH_TYPED, change, notesFor, vatInside, type Bill } from "@/lib/counter-bill";
import { compareDecimals, subtractDecimals } from "@/lib/decimal";
import { useT } from "@/lib/i18n/client";
import { useCounterQr } from "@/lib/query/counter-sales";
import { cn } from "@/lib/utils";
import { baht, CARD, MAIN_PRESS, PRESS } from "./parts";

/** The code for this bill, or why there is none. */
function TransferPart({ total, promptpay }: { total: string | null; promptpay: boolean }) {
  const t = useT();
  const qr = useCounterQr(promptpay ? total : null);
  return (
    <div className="wc-view-in flex flex-col items-center gap-2.5 text-center">
      {promptpay ? (
        <div className="grid h-[15rem] w-[15rem] place-items-center rounded-[var(--r-lg)] border border-[var(--border)] bg-white p-1.5 [&>svg]:h-full [&>svg]:w-full">
          {total && qr.data ? (
            <QrSvg modules={qr.data.modules} size={240} label={t("counter.qrAlt", { amount: baht(total) })} />
          ) : (
            // always on white, whatever the theme
            <p className="p-4 text-[#586577]" role={qr.isError ? "alert" : undefined}>
              {!total ? t("counter.qrEmpty") : qr.isError ? t("counter.qrFailed") : t("common.loading")}
            </p>
          )}
        </div>
      ) : (
        <p className="text-[var(--muted)]">{t("counter.noPromptPay")}</p>
      )}
      {promptpay && total ? <p className="text-[1.0625rem] font-semibold">{t("counter.qrAmount", { amount: baht(total) })}</p> : null}
      {promptpay && qr.data?.payee ? <p className="text-[0.9375rem] text-[var(--muted)]">{t("counter.qrPayee", { name: qr.data.payee })}</p> : null}
      <p className="text-[var(--warning)]">{t("counter.checkBank")}</p>
    </div>
  );
}

function CashPart({
  bill,
  total,
  cashRef,
  onCash,
  onEnter,
}: {
  bill: Bill;
  total: string | null;
  cashRef: React.RefObject<HTMLInputElement | null>;
  onCash: (cash: string) => void;
  onEnter: () => void;
}) {
  const t = useT();
  const back = total ? change(bill, total) : null;
  const short = back !== null && compareDecimals(back, "0") < 0;
  // nobody hands over a note more than needed: more than a whole one back is a slip of the finger
  const odd = back !== null && compareDecimals(back, "1000") >= 0;
  return (
    <div className="wc-view-in flex flex-col gap-3">
      <label className="flex items-center justify-between gap-4">
        <span className="font-medium">{t("counter.cashReceived")}</span>
        <input
          ref={cashRef}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          value={bill.cash}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            const cash = e.currentTarget.value.replaceAll(",", "");
            if (CASH_TYPED.test(cash)) onCash(cash);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            onEnter();
          }}
          className="tnum h-14 w-3/5 rounded-[var(--r-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-right text-[1.625rem] font-semibold placeholder:text-[var(--faint)]"
        />
      </label>
      {total ? (
        <div className="flex flex-wrap gap-2">
          {[["", total] as const, ...notesFor(total).map((n) => [n, n] as const)].map(([label, value]) => (
            <button key={label || "exact"} type="button" className={cn(PRESS, "tnum h-12 flex-[1_1_5rem] font-semibold")} onClick={() => onCash(value)}>
              {label ? Number(label).toLocaleString("en-US") : t("counter.exact")}
            </button>
          ))}
        </div>
      ) : null}
      <div
        role="status"
        className={cn(
          "flex items-baseline justify-between gap-4 rounded-[var(--r-md)] px-[1.125rem] py-3.5 transition-colors duration-300",
          short || odd ? "bg-[var(--warning-subtle)] text-[var(--warning)]" : "bg-[var(--success-subtle)] text-[var(--success)]",
        )}
      >
        <span className="font-semibold">{short ? t("counter.stillShort") : t("counter.change")}</span>
        <span className="tnum text-[2.5rem] font-bold leading-[1.15]">{baht(back === null ? "0" : short ? subtractDecimals("0", back, 2) : back)}</span>
      </div>
      {odd ? <p className="text-[0.9375rem] text-[var(--warning)]">{t("counter.oddChange")}</p> : null}
    </div>
  );
}

export interface PayButton {
  label: string;
  ready: boolean;
}

export function PayPanel({
  bill,
  total,
  vatRate,
  promptpay,
  walkIn,
  button,
  busy,
  problem,
  cashRef,
  payRef,
  onCustomer,
  onNoCustomer,
  onMethod,
  onCash,
  onPay,
}: {
  bill: Bill;
  total: string | null;
  vatRate: string | null;
  promptpay: boolean;
  walkIn: string;
  button: PayButton;
  busy: boolean;
  problem: string[];
  cashRef: React.RefObject<HTMLInputElement | null>;
  payRef: React.RefObject<HTMLButtonElement | null>;
  onCustomer: () => void;
  onNoCustomer: () => void;
  onMethod: (method: Bill["method"]) => void;
  onCash: (cash: string) => void;
  onPay: () => void;
}) {
  const t = useT();
  const locked = busy || bill.unsure;
  const lines = t("counter.lines", { n: bill.lines.length });
  return (
    <aside
      aria-label={t("counter.payment")}
      className={cn(CARD, "flex min-w-[min(100%,20rem)] flex-[1_1_24rem] flex-col gap-[1.125rem] overflow-y-auto px-6 pb-6 pt-5")}
    >
      <fieldset disabled={locked} className="flex min-w-0 flex-col gap-[1.125rem]">
        <div className="flex items-center justify-between gap-3">
          <span className="flex min-w-0 items-center gap-2 font-medium">
            <UserRound aria-hidden className="h-5 w-5 flex-none text-[var(--muted)]" />
            <span className="truncate">{bill.customer?.name ?? walkIn}</span>
          </span>
          <span className="flex flex-none gap-1.5">
            {bill.customer ? (
              <button type="button" className={cn(PRESS, "grid h-11 w-11 place-items-center")} aria-label={t("counter.noCustomer", { name: walkIn })} onClick={onNoCustomer}>
                <X aria-hidden className="h-[1.125rem] w-[1.125rem]" />
              </button>
            ) : null}
            <button type="button" className={cn(PRESS, "h-11 px-3.5 text-[0.9375rem]")} onClick={onCustomer}>
              {t("counter.chooseCustomer")}
            </button>
          </span>
        </div>

        <div className="border-y border-[var(--border)] pb-[1.125rem] pt-4">
          <div className="text-[var(--muted)]">{t("counter.toPay")}</div>
          <div data-testid="counter-total" className="tnum text-[3.75rem] font-bold leading-[1.1] tracking-[-0.02em]">
            {baht(total ?? "0")}
          </div>
          <div className="tnum mt-1 text-[0.9375rem] text-[var(--muted)]">
            {lines}
            {vatRate && total ? ` · ${t("counter.vatIncluded", { rate: Number(vatRate), vat: baht(vatInside(total, vatRate)) })}` : ""}
          </div>
        </div>

        <div role="group" aria-label={t("counter.method")} className="grid grid-cols-2 gap-1 rounded-[var(--r-md)] bg-[var(--surface-sunken)] p-1">
          {(["CASH", "TRANSFER"] as const).map((method) => (
            <button
              key={method}
              type="button"
              aria-pressed={bill.method === method}
              onClick={() => onMethod(method)}
              className={cn(
                "h-12 rounded-[var(--r-md)] border font-semibold transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-[var(--focus)]",
                bill.method === method
                  ? "border-[var(--accent)] bg-[var(--surface)] text-[var(--accent)]"
                  : "border-transparent text-[var(--muted)] hover:text-[var(--foreground)]",
              )}
            >
              {method === "CASH" ? t("counter.cash") : promptpay ? t("counter.promptpay") : t("counter.transfer")}
            </button>
          ))}
        </div>

        {bill.method === "CASH" ? (
          <CashPart bill={bill} total={total} cashRef={cashRef} onCash={onCash} onEnter={() => payRef.current?.focus()} />
        ) : (
          <TransferPart total={total} promptpay={promptpay} />
        )}
      </fieldset>

      <div className="flex-1" />
      {problem.length ? (
        <div role="alert" className="wc-view-in rounded-[var(--r-md)] bg-[var(--danger-subtle)] px-4 py-3 text-[var(--danger)]">
          {problem.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      ) : null}
      <button ref={payRef} type="button" className={MAIN_PRESS} disabled={!button.ready} aria-keyshortcuts="F9" onClick={onPay}>
        <span>{button.label}</span>
        {button.ready ? (
          <kbd aria-hidden className="rounded-[var(--r-sm)] border border-current px-2 py-0.5 text-[0.875rem] font-medium opacity-80">
            F9
          </kbd>
        ) : null}
      </button>
    </aside>
  );
}
