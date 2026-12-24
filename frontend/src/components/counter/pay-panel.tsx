"use client";

import * as React from "react";
import { Banknote, QrCode, TriangleAlert, UserRound, X } from "lucide-react";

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
    <div className="wc-counter-qr wc-view-in">
      {promptpay ? (
        <div className="wc-counter-qr-code grid place-items-center rounded-[var(--r-lg)] border border-[var(--border)] bg-white p-2 [&>svg]:h-full [&>svg]:w-full">
          {total && qr.data ? (
            <QrSvg modules={qr.data.modules} size={240} label={t("counter.qrAlt", { amount: baht(total) })} />
          ) : (
            // always on white, whatever the theme
            <p className="p-3 text-center text-[#586577]" role={qr.isError ? "alert" : undefined}>
              {!total ? t("counter.qrEmpty") : qr.isError ? t("counter.qrFailed") : t("common.loading")}
            </p>
          )}
        </div>
      ) : (
        <p className="text-[var(--muted)]">{t("counter.noPromptPay")}</p>
      )}
      <div className="flex min-w-0 flex-col gap-2 leading-[1.4]">
        {promptpay && total ? <p className="text-[1.0625rem] font-semibold">{t("counter.qrAmount", { amount: baht(total) })}</p> : null}
        {promptpay && qr.data?.payee ? <p className="text-[0.9375rem] text-[var(--muted)]">{t("counter.qrPayee", { name: qr.data.payee })}</p> : null}
        <p className="rounded-[var(--r-md)] bg-[var(--warning-subtle)] px-3 py-2 text-[0.9375rem] text-[var(--warning)]">{t("counter.checkBank")}</p>
      </div>
    </div>
  );
}

/** What the buttons for notes say while the bill is empty: they are there from the start, so nothing jumps in later. */
const USUAL_NOTES = ["100", "500", "1000"];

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
    <div className="wc-counter-cash wc-view-in">
      <label className="relative block">
        <span className="pointer-events-none absolute inset-y-0 left-4 flex items-center font-medium">{t("counter.cashReceived")}</span>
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
          className="tnum h-[var(--cash-field)] w-full rounded-[var(--r-lg)] border border-[var(--border-strong)] bg-[var(--surface)] pl-32 pr-4 text-right text-[1.75rem] font-semibold placeholder:text-[var(--faint)]"
        />
      </label>
      <div className="grid auto-cols-fr grid-flow-col gap-2">
        {[["", total ?? ""] as const, ...(total ? notesFor(total) : USUAL_NOTES).map((n) => [n, n] as const)].map(([label, value]) => (
          <button key={label || "exact"} type="button" disabled={!total} className={cn(PRESS, "tnum h-[var(--cash-note)] font-semibold")} onClick={() => onCash(value)}>
            {label ? Number(label).toLocaleString("en-US") : t("counter.exact")}
          </button>
        ))}
      </div>
      <div
        role="status"
        className={cn(
          "flex h-[var(--cash-back)] items-center justify-between gap-4 rounded-[var(--r-lg)] px-4 transition-colors duration-300",
          back === null
            ? "bg-[var(--surface-sunken)] text-[var(--muted)]"
            : short || odd
              ? "bg-[var(--warning-subtle)] text-[var(--warning)]"
              : "bg-[var(--success-subtle)] text-[var(--success)]",
        )}
      >
        <span className="min-w-0">
          <span className="block font-semibold">{short ? t("counter.stillShort") : t("counter.change")}</span>
          {odd ? <span className="line-clamp-2 text-[0.875rem] leading-[1.3]">{t("counter.oddChange")}</span> : null}
        </span>
        <span className="tnum flex-none text-[2.5rem] font-bold leading-none">{baht(back === null ? "0" : short ? subtractDecimals("0", back, 2) : back)}</span>
      </div>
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
  const onDark =
    "border border-white/35 bg-white/10 font-medium transition-colors duration-200 hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:pointer-events-none disabled:opacity-60";
  return (
    <aside aria-label={t("counter.payment")} className={cn(CARD, "flex min-h-0 min-w-0 flex-col gap-4 overflow-hidden p-4")}>
      <fieldset disabled={locked} className="contents">
        <div className="wc-counter-total flex flex-none flex-col rounded-[var(--r-lg)] px-5 pb-4 pt-3">
          <div className="flex h-11 items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-2 font-medium">
              <UserRound aria-hidden className="h-5 w-5 flex-none opacity-80" />
              <span className="truncate">{bill.customer?.name ?? walkIn}</span>
            </span>
            <span className="flex flex-none gap-1.5">
              {bill.customer ? (
                <button type="button" className={cn(onDark, "grid h-10 w-10 place-items-center rounded-[var(--r-md)]")} aria-label={t("counter.noCustomer", { name: walkIn })} onClick={onNoCustomer}>
                  <X aria-hidden className="h-[1.125rem] w-[1.125rem]" />
                </button>
              ) : null}
              <button type="button" className={cn(onDark, "h-10 rounded-[var(--r-md)] px-3.5 text-[0.9375rem]")} onClick={onCustomer}>
                {t("counter.chooseCustomer")}
              </button>
            </span>
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-3 border-t border-white/20 pt-3">
            <span className="font-medium">{t("counter.toPay")}</span>
            <span className="tnum text-[0.9375rem] text-white/85">{lines}</span>
          </div>
          <div key={total ?? "0"} data-testid="counter-total" className="wc-counter-tick tnum text-right text-[4rem] font-bold leading-[1.1] tracking-[-0.02em]">
            {baht(total ?? "0")}
          </div>
          <div className="tnum min-h-[1.4em] text-right text-[0.9375rem] leading-[1.4] text-white/85">
            {vatRate && total ? t("counter.vatIncluded", { rate: Number(vatRate), vat: baht(vatInside(total, vatRate)) }) : ""}
          </div>
        </div>

        <div role="group" aria-label={t("counter.method")} className="relative grid flex-none grid-cols-2 rounded-[var(--r-lg)] bg-[var(--surface-sunken)] p-1">
          <span
            aria-hidden
            className={cn(
              "absolute inset-y-1 left-1 w-[calc(50%-0.25rem)] rounded-[var(--r-md)] border border-[var(--accent)] bg-[var(--surface)] transition-transform duration-300 ease-[var(--ease-out-soft)]",
              bill.method === "TRANSFER" && "translate-x-full",
            )}
          />
          {(["CASH", "TRANSFER"] as const).map((method) => {
            const Icon = method === "CASH" ? Banknote : QrCode;
            return (
              <button
                key={method}
                type="button"
                aria-pressed={bill.method === method}
                onClick={() => onMethod(method)}
                className={cn(
                  "relative flex h-12 items-center justify-center gap-2 rounded-[var(--r-md)] font-semibold transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-[var(--focus)]",
                  bill.method === method ? "text-[var(--accent)]" : "text-[var(--muted)] hover:text-[var(--foreground)]",
                )}
              >
                <Icon aria-hidden className="h-5 w-5" />
                {method === "CASH" ? t("counter.cash") : promptpay ? t("counter.promptpay") : t("counter.transfer")}
              </button>
            );
          })}
        </div>

        <div className="wc-counter-money">
          {bill.method === "CASH" ? (
            <CashPart bill={bill} total={total} cashRef={cashRef} onCash={onCash} onEnter={() => payRef.current?.focus()} />
          ) : (
            <TransferPart total={total} promptpay={promptpay} />
          )}
        </div>
      </fieldset>

      {problem.length ? (
        <div role="alert" className="wc-view-in flex flex-none gap-2.5 rounded-[var(--r-lg)] bg-[var(--danger-subtle)] px-4 py-3 text-[var(--danger)]">
          <TriangleAlert aria-hidden className="mt-0.5 h-5 w-5 flex-none" />
          <div>
            {problem.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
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
