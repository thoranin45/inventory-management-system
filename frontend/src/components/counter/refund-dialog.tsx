"use client";

import * as React from "react";
import { Banknote, CircleCheck, Landmark, Minus, Plus, Printer, TriangleAlert } from "lucide-react";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { LoadingState } from "@/components/ui/states";
import { isApiError } from "@/lib/api/errors";
import type { CounterRefund, RefundableSale, RefundLine } from "@/lib/api/schemas/counter-sales";
import { newClientRequestId } from "@/lib/api/schemas/payments";
import { plainNumber } from "@/lib/api/schemas/units";
import { refundAmount } from "@/lib/counter-bill";
import { compareDecimals, divideDecimals, isDecimalString, isZero, subtractDecimals, sumDecimals } from "@/lib/decimal";
import { businessDayAndTime, formatDocDate } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { useRefund, useRefundableSale } from "@/lib/query/counter-sales";
import { cn } from "@/lib/utils";
import { ApprovalForm } from "./approval-form";
import { Toggle } from "./fields";
import { ALERT, baht, DIALOG, FIELD, GO_PRESS, isUnsure, MAIN_PRESS, PRESS, refusal, TALL_DIALOG } from "./parts";

const COUNT_TYPED = /^\d{0,6}(\.\d{0,3})?$/;
const REASONS = ["counter.refundReason1", "counter.refundReason2", "counter.refundReason3"] as const;

/** "87" is this year's RC-2026-0087: the rest of the number is the same on every receipt. */
export function fullReceiptNumber(typed: string, today = businessDayAndTime(new Date().toISOString())?.day ?? ""): string {
  const text = typed.trim().toUpperCase();
  return /^\d{1,6}$/.test(text) ? `RC-${today.slice(0, 4)}-${text.padStart(4, "0")}` : text;
}

/** What was typed for a line, as a quantity: null when it is none, or more than can come back. */
function wantedOf(line: RefundLine, typed: string | undefined): string | null {
  const count = (typed ?? "").trim().replace(/\.$/, "") || "0";
  return isDecimalString(count) && compareDecimals(count, line.left_quantity) <= 0 ? count : null;
}

function LineRow({ line, typed, onCount }: { line: RefundLine; typed: string | undefined; onCount: (count: string) => void }) {
  const t = useT();
  const unit = line.base_unit_name ?? "";
  const wanted = wantedOf(line, typed);
  const sold = plainNumber(line.quantity);
  const packs = isZero(subtractDecimals(line.unit_factor, "1")) ? "" : ` (${plainNumber(divideDecimals(line.quantity, line.unit_factor, 3))} ${line.unit_name ?? ""})`;
  const nothing = isZero(line.left_quantity);
  const step = (by: 1 | -1) => {
    const now = wanted ?? line.left_quantity;
    const next = by === 1 ? sumDecimals([now, "1"]) : subtractDecimals(now, "1");
    const within = compareDecimals(next, line.left_quantity) > 0 ? line.left_quantity : compareDecimals(next, "0") < 0 ? "0" : next;
    onCount(isZero(within) ? "" : plainNumber(within));
  };
  const round =
    "grid h-11 w-11 flex-none place-items-center text-[var(--muted)] transition-colors duration-200 hover:bg-[var(--accent-subtle)] hover:text-[var(--accent)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)] disabled:pointer-events-none disabled:opacity-40";
  return (
    <li className={cn("flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--border)] px-2 py-3 transition-colors duration-200", wanted !== null && !isZero(wanted) && "bg-[var(--accent-subtle)]")}>
      <div className="min-w-0 flex-1 basis-52">
        <div className="font-medium leading-[1.35]">{line.description}</div>
        <div className="tnum text-[0.9375rem] leading-[1.35] text-[var(--muted)]">
          {sold} {unit}
          {packs} · {t("counter.refundPaid", { amount: baht(line.line_total) })} · {nothing ? t("counter.refundLineGone") : t("counter.refundLeft", { n: plainNumber(line.left_quantity), unit })}
        </div>
      </div>
      {nothing ? null : (
        <div className="flex flex-none items-center gap-2">
          <div className="flex items-center overflow-hidden rounded-[var(--r-lg)] border border-[var(--border-strong)] bg-[var(--surface)]">
            <button type="button" className={round} disabled={wanted !== null && isZero(wanted)} aria-label={t("counter.fewer", { name: line.description })} onClick={() => step(-1)}>
              <Minus aria-hidden className="h-5 w-5" />
            </button>
            <input
              inputMode="decimal"
              autoComplete="off"
              placeholder="0"
              aria-label={t("counter.refundCount", { name: line.description })}
              aria-invalid={wanted === null}
              value={typed ?? ""}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => {
                const count = e.currentTarget.value.replaceAll(",", "");
                if (COUNT_TYPED.test(count)) onCount(count);
              }}
              className="tnum h-11 w-16 border-x border-[var(--border)] bg-transparent text-center text-[1.125rem] font-semibold transition-colors duration-200 placeholder:text-[var(--faint)] aria-invalid:bg-[var(--danger-subtle)]"
            />
            <button type="button" className={round} disabled={wanted === line.left_quantity} aria-label={t("counter.more", { name: line.description })} onClick={() => step(1)}>
              <Plus aria-hidden className="h-5 w-5" />
            </button>
          </div>
          <button type="button" className={cn(PRESS, "h-11 px-3")} aria-label={t("counter.refundAllOf", { name: line.description })} onClick={() => onCount(plainNumber(line.left_quantity))}>
            {t("counter.refundAll")}
          </button>
        </div>
      )}
    </li>
  );
}

/** What comes back, why and how the money goes: then an admin's yes, then it is done in one step. */
function RefundForm({ sale, admin, onChanged, onDone }: { sale: RefundableSale; admin: boolean; onChanged: () => void; onDone: (refund: CounterRefund) => void }) {
  const { t, locale } = useI18n();
  const send = useRefund();
  /** one id for this refund: sent twice, it is given back once */
  const [id] = React.useState(newClientRequestId);
  const [counts, setCounts] = React.useState<Record<number, string>>({});
  const [method, setMethod] = React.useState<"CASH" | "TRANSFER">(sale.payment_method === "CASH" ? "CASH" : "TRANSFER");
  const [reason, setReason] = React.useState("");
  const [approving, setApproving] = React.useState(false);
  /** it was sent and no answer came: only sending the same again is left */
  const [unsure, setUnsure] = React.useState<{ approval?: string } | null>(null);
  const [problem, setProblem] = React.useState("");

  const wanted = sale.lines.map((line) => ({ line, quantity: wantedOf(line, counts[line.invoice_item_id]) }));
  const back = wanted.flatMap(({ line, quantity }) => (quantity === null || isZero(quantity) ? [] : [{ line, quantity }]));
  const tooMuch = wanted.some((w) => w.quantity === null);
  const total = sumDecimals(back.map(({ line, quantity }) => refundAmount(line, quantity)), 2);
  const locked = send.isPending || unsure !== null;
  const missing = tooMuch ? "counter.refundTooMuch" : isZero(total) ? "counter.refundChoose" : !reason.trim() ? "counter.refundWhy" : null;
  const left = sale.lines.some((line) => !isZero(line.left_quantity));
  const at = businessDayAndTime(sale.sold_at);

  const give = async (approval?: string) => {
    setApproving(false);
    setProblem("");
    try {
      onDone(
        await send.mutateAsync({
          sale_id: sale.id,
          client_request_id: id,
          items: back.map(({ line, quantity }) => ({ invoice_item_id: line.invoice_item_id, quantity })),
          expected_amount: total,
          method,
          reason: reason.trim(),
          ...(approval ? { approval } : {}),
        }),
      );
    } catch (error) {
      if (isUnsure(error)) {
        setUnsure({ approval });
        return setProblem(t("counter.refundUnsure"));
      }
      setUnsure(null);
      setProblem(refusal(t, error).join(" "));
      onChanged();
    }
  };

  return (
    <div className="wc-view-in flex min-h-0 flex-1 gap-6 max-[1023.98px]:flex-none max-[1023.98px]:flex-col">
      <section aria-label={sale.receipt_number} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-none flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="tnum text-[1.125rem] font-semibold">{sale.receipt_number}</h3>
            <p className="tnum text-[0.9375rem] text-[var(--muted)]">
              {t("counter.refundSold", { date: formatDocDate(at?.day, locale), time: at?.time ?? "", who: sale.sold_by, amount: baht(sale.amount_due) })}
              {sale.customer_name ? ` · ${sale.customer_name}` : ""}
            </p>
          </div>
          {left && !sale.voided ? (
            <button
              type="button"
              disabled={locked || approving}
              className={cn(PRESS, "h-11 px-4")}
              onClick={() => setCounts(Object.fromEntries(sale.lines.map((l) => [l.invoice_item_id, isZero(l.left_quantity) ? "" : plainNumber(l.left_quantity)])))}
            >
              {t("counter.refundEverything")}
            </button>
          ) : null}
        </div>
        {sale.refunds.length ? (
          <p className="tnum flex-none text-[0.9375rem] text-[var(--warning)]">
            {t("counter.refundBefore", { list: sale.refunds.map((r) => `${r.number} ${baht(r.amount)}`).join(", ") })}
          </p>
        ) : null}
        <fieldset disabled={locked || approving || sale.voided} className="wc-counter-list min-h-0 min-w-0 flex-1 overflow-y-auto border-t border-[var(--border)] max-[1023.98px]:overflow-visible">
          <ul>
            {sale.lines.map((line) => (
              <LineRow key={line.invoice_item_id} line={line} typed={counts[line.invoice_item_id]} onCount={(count) => setCounts((c) => ({ ...c, [line.invoice_item_id]: count }))} />
            ))}
          </ul>
        </fieldset>
      </section>

      {sale.voided || !left ? (
        <p className="flex w-[22rem] flex-none items-center justify-center rounded-[var(--r-lg)] bg-[var(--surface-sunken)] p-6 text-center max-[1023.98px]:w-full">
          {t(sale.voided ? "counter.refundVoided" : "counter.refundNothing")}
        </p>
      ) : (
        <section aria-label={t("counter.refundMoney")} className="wc-counter-list flex w-[24rem] flex-none flex-col gap-4 overflow-y-auto max-[1023.98px]:w-full max-[1023.98px]:overflow-visible">
          <div className="wc-counter-total flex-none rounded-[var(--r-lg)] px-5 pb-3 pt-3">
            <div className="font-medium">{t("counter.refundMoney")}</div>
            <div key={total} data-testid="refund-total" className="wc-counter-tick tnum text-right text-[3rem] font-bold leading-[1.15] tracking-[-0.02em]">
              {baht(total)}
            </div>
          </div>
          {approving ? (
            <ApprovalForm
              ask={{ purpose: "REFUND", client_request_id: id, sale_id: sale.id, amount: total }}
              onApproved={(a) => void give(a.approval)}
              onBack={() => setApproving(false)}
            />
          ) : (
            <>
              <fieldset disabled={locked} className="contents">
                <Toggle
                  label={t("counter.refundMethod")}
                  value={method}
                  options={[{ key: "CASH", label: t("counter.refundCash"), icon: Banknote }, { key: "TRANSFER", label: t("counter.refundTransfer"), icon: Landmark }]}
                  onChange={setMethod}
                />
                <div className="flex flex-none flex-col gap-2">
                  <input className={FIELD} maxLength={200} placeholder={t("counter.refundReason")} aria-label={t("counter.refundReason")} value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
                  <div className="flex flex-wrap gap-2">
                    {REASONS.map((key) => (
                      <button key={key} type="button" className={cn(PRESS, "min-h-10 px-3 text-[0.9375rem]")} aria-pressed={reason === t(key)} onClick={() => setReason(t(key))}>
                        {t(key)}
                      </button>
                    ))}
                  </div>
                </div>
              </fieldset>
              {problem ? (
                <p role="alert" className={cn(ALERT, "flex gap-2")}>
                  <TriangleAlert aria-hidden className="mt-0.5 h-5 w-5 flex-none" />
                  {problem}
                </p>
              ) : null}
              <button
                type="button"
                className={cn(MAIN_PRESS, "min-h-[3.75rem]")}
                disabled={send.isPending || (!unsure && missing !== null)}
                onClick={() => (unsure ? void give(unsure.approval) : admin ? void give() : setApproving(true))}
              >
                {send.isPending
                  ? t("counter.selling")
                  : unsure
                    ? t("counter.sendAgain")
                    : missing
                      ? t(missing)
                      : t(admin ? "counter.refundGo" : "counter.refundAsk", { amount: baht(total) })}
              </button>
            </>
          )}
        </section>
      )}
    </div>
  );
}

type Printing = "getting" | "sent" | "failed";

function Done({ refund, printing, onPrint, onAnother, onClose }: { refund: CounterRefund; printing: Printing; onPrint: () => void; onAnother: () => void; onClose: () => void }) {
  const t = useT();
  return (
    <div className="wc-view-in mx-auto flex w-[min(100%,34rem)] flex-1 flex-col justify-center gap-5">
      <h3 role="status" className="flex items-center gap-3 text-[1.25rem] font-semibold text-[var(--success)]">
        <CircleCheck aria-hidden className="h-7 w-7" />
        {t("counter.refundDone")}
      </h3>
      {refund.repeated ? <p role="alert" className="rounded-[var(--r-md)] bg-[var(--warning-subtle)] px-4 py-2.5 text-[var(--warning)]">{t(refund.differs ? "counter.refundDiffers" : "counter.refundRepeated")}</p> : null}
      <div className="wc-counter-total rounded-[var(--r-lg)] px-6 py-4">
        <div className="text-[1.0625rem] font-medium">{t(refund.method === "CASH" ? "counter.refundGive" : "counter.refundGiveTransfer")}</div>
        <div data-testid="refund-done-amount" className="tnum text-right text-[4rem] font-bold leading-[1.1] tracking-[-0.02em]">{baht(refund.amount)}</div>
      </div>
      <ul className="flex flex-col gap-1.5 text-[var(--muted)]">
        <li>{t("counter.refundFactNote", { number: refund.number })}</li>
        <li>{t("counter.refundFactStock")}</li>
        {printing === "failed" ? <li role="alert" className="text-[var(--danger)]">{t("counter.refundPrintFailed")}</li> : null}
      </ul>
      <div className="grid grid-cols-3 gap-3 max-[479.98px]:grid-cols-1">
        <button type="button" className={cn(PRESS, "flex min-h-[3rem] items-center justify-center gap-2 px-3")} disabled={printing === "getting"} onClick={onPrint}>
          <Printer aria-hidden className="h-5 w-5" />
          {t("counter.printAgain")}
        </button>
        <button type="button" className={cn(PRESS, "min-h-[3rem] px-3")} onClick={onAnother}>
          {t("counter.refundAnother")}
        </button>
        <button type="button" autoFocus className={cn(GO_PRESS, "min-h-[3rem] px-3")} onClick={onClose}>
          {t("counter.refundClose")}
        </button>
      </div>
    </div>
  );
}

function Body({ first, admin, onPrint, onClose }: { first: string; admin: boolean; onPrint: (refundId: number) => Promise<void>; onClose: () => void }) {
  const t = useT();
  const [typed, setTyped] = React.useState(first);
  const [receipt, setReceipt] = React.useState(first);
  const [done, setDone] = React.useState<CounterRefund | null>(null);
  const [printing, setPrinting] = React.useState<Printing>("getting");
  const sale = useRefundableSale(receipt);
  const print = async (refund: CounterRefund) => {
    setPrinting("getting");
    try {
      await onPrint(refund.id);
      setPrinting("sent");
    } catch {
      setPrinting("failed");
    }
  };
  if (done)
    return (
      <Done
        refund={done}
        printing={printing}
        onPrint={() => void print(done)}
        onClose={onClose}
        onAnother={() => {
          setDone(null);
          setTyped("");
          setReceipt("");
        }}
      />
    );
  return (
    <>
      <form
        className="flex flex-none gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          const number = fullReceiptNumber(typed);
          setTyped(number);
          if (number === receipt) void sale.refetch();
          else setReceipt(number);
        }}
      >
        <input
          autoFocus={!first}
          className={cn(FIELD, "tnum min-w-0 max-w-[24rem]")}
          autoComplete="off"
          spellCheck={false}
          maxLength={40}
          placeholder={t("counter.refundReceiptHint")}
          aria-label={t("counter.refundReceipt")}
          value={typed}
          onChange={(e) => setTyped(e.currentTarget.value)}
        />
        <button type="submit" className={cn(GO_PRESS, "h-[3.25rem] flex-none")} disabled={typed.trim() === "" || sale.isFetching}>
          {t("counter.refundFind")}
        </button>
      </form>
      {receipt && sale.isError ? (
        <p role="alert" className={ALERT}>
          {isApiError(sale.error) ? refusal(t, sale.error).join(" ") : t("common.somethingWrong")}
        </p>
      ) : receipt && sale.data ? (
        <RefundForm key={sale.data.id} sale={sale.data} admin={admin} onChanged={() => void sale.refetch()} onDone={(refund) => { setDone(refund); void print(refund); }} />
      ) : receipt ? (
        <LoadingState label={t("common.loading")} />
      ) : (
        <p className="grid flex-1 place-items-center rounded-[var(--r-lg)] bg-[var(--surface-sunken)] p-8 text-[var(--muted)]">{t("counter.refundStart")}</p>
      )}
    </>
  );
}

/** Goods that come back, found by the number on the receipt. */
export function RefundDialog({
  open,
  receipt,
  admin,
  onPrint,
  onOpenChange,
}: {
  open: boolean;
  /** opened from one of the last bills; "" to look for one */
  receipt: string;
  admin: boolean;
  onPrint: (refundId: number) => Promise<void>;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t("counter.refundTitle")}
        description={t("counter.refundLede")}
        className={cn(DIALOG, TALL_DIALOG, "w-[min(68rem,94vw)] max-[1023.98px]:overflow-y-auto")}
      >
        <Body first={receipt} admin={admin} onPrint={onPrint} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
