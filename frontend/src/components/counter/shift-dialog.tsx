"use client";

import * as React from "react";
import { CircleCheck, TriangleAlert } from "lucide-react";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { CounterShift, ShiftFigures } from "@/lib/api/schemas/counter-sales";
import { newClientRequestId } from "@/lib/api/schemas/payments";
import { typedMoney } from "@/lib/counter-bill";
import { compareDecimals, subtractDecimals } from "@/lib/decimal";
import { businessDayAndTime } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import { useCloseShift, useMoveCash } from "@/lib/query/counter-sales";
import { drawerRows, otherRows, shiftResult, type ShiftRow } from "@/lib/shift-figures";
import { cn } from "@/lib/utils";
import { AskDialog } from "./ask-dialog";
import { CashCount } from "./cash-count";
import { MoneyField, Toggle } from "./fields";
import { ALERT, baht, DIALOG, FIELD, GO_PRESS, isUnsure, MAIN_PRESS, PRESS, refusal } from "./parts";

const HEAD = "text-[1.0625rem] font-semibold";
const timeOf = (iso: string) => businessDayAndTime(iso)?.time ?? "";

/** Change from the safe, ice paid from the drawer: without a line here the count can't match. */
function Moves({ shift }: { shift: CounterShift }) {
  const t = useT();
  const save = useMoveCash();
  const [id, setId] = React.useState(newClientRequestId);
  const [direction, setDirection] = React.useState<"IN" | "OUT">("IN");
  const [amount, setAmount] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [problem, setProblem] = React.useState("");
  const money = typedMoney(amount);
  const ready = money !== null && compareDecimals(money, "0") > 0 && reason.trim() !== "" && !save.isPending;

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || money === null) return;
    setProblem("");
    try {
      await save.mutateAsync({ client_request_id: id, direction, amount: money, reason: reason.trim() });
      setAmount("");
      setReason("");
    } catch (error) {
      // the same id until there is an answer: pressing again never writes it down twice
      if (isUnsure(error)) return setProblem(t("counter.moveUnsure"));
      setProblem(refusal(t, error).join(" "));
    }
    setId(newClientRequestId());
  };

  return (
    <section aria-label={t("counter.movesTitle")} className="flex min-w-0 flex-col gap-3">
      <h3 className={HEAD}>{t("counter.movesTitle")}</h3>
      <p className="text-[0.9375rem] text-[var(--muted)]">{t("counter.movesLede")}</p>
      <form className="flex flex-col gap-3" onSubmit={(e) => void send(e)}>
        <Toggle
          label={t("counter.moveWay")}
          value={direction}
          options={[{ key: "IN", label: t("counter.moveIn") }, { key: "OUT", label: t("counter.moveOut") }]}
          onChange={setDirection}
        />
        <MoneyField label={t("counter.moveAmount")} value={amount} onValue={setAmount} />
        <input className={FIELD} maxLength={200} placeholder={t("counter.moveReason")} aria-label={t("counter.moveReason")} value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
        {problem ? (
          <p role="alert" className={ALERT}>
            {problem}
          </p>
        ) : null}
        <button type="submit" disabled={!ready} className={cn(PRESS, "min-h-11 px-4")}>
          {t(save.isPending ? "counter.selling" : "counter.moveSave")}
        </button>
      </form>
      {shift.cash_moves.length ? (
        <ul>
          {shift.cash_moves.toReversed().map((move) => (
            <li key={move.id} className="wc-view-in flex items-baseline justify-between gap-4 border-t border-[var(--border)] py-2">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="tnum text-[var(--muted)]">{timeOf(move.created_at)}</span> {move.reason}
              </span>
              <span className="tnum flex-none font-semibold">{compareDecimals(move.amount, "0") > 0 ? `+${baht(move.amount)}` : `−${baht(subtractDecimals("0", move.amount, 2))}`}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="border-t border-[var(--border)] py-2 text-[0.9375rem] text-[var(--muted)]">{t("counter.movesNone")}</p>
      )}
    </section>
  );
}

/** Count, then close. What should be there is said only afterwards. Also used for somebody who went home. */
export function CloseForm({ shiftId, blocked, waiting = 0, onClosed }: { shiftId: number; blocked?: string; waiting?: number; onClosed: (shift: ShiftFigures) => void }) {
  const t = useT();
  const close = useCloseShift();
  const [cash, setCash] = React.useState("");
  const [note, setNote] = React.useState("");
  const [asking, setAsking] = React.useState(false);
  const counted = typedMoney(cash);
  const send = () => {
    setAsking(false);
    if (counted !== null) close.mutate({ id: shiftId, counted_cash: counted, ...(note.trim() ? { note: note.trim() } : {}) }, { onSuccess: onClosed });
  };
  return (
    <section aria-label={t("counter.closeTitle")} className="flex min-w-0 flex-col gap-3">
      <h3 className={HEAD}>{t("counter.closeTitle")}</h3>
      <CashCount label={t("counter.closeCash")} value={cash} onValue={setCash} />
      <input className={FIELD} maxLength={300} placeholder={t("counter.closeNote")} aria-label={t("counter.closeNote")} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
      {blocked || waiting ? (
        <p className="flex gap-2 rounded-[var(--r-md)] bg-[var(--warning-subtle)] px-4 py-2.5 text-[var(--warning)]">
          <TriangleAlert aria-hidden className="mt-0.5 h-5 w-5 flex-none" />
          {blocked ?? t("counter.closeWaiting", { n: waiting })}
        </p>
      ) : null}
      {close.isError ? (
        <p role="alert" className={ALERT}>
          {isUnsure(close.error) ? t("counter.closeUnsureAnswer") : refusal(t, close.error).join(" ")}
        </p>
      ) : null}
      <button type="button" className={cn(MAIN_PRESS, "min-h-[3.5rem]")} disabled={counted === null || Boolean(blocked) || close.isPending} onClick={() => setAsking(true)}>
        {t(close.isPending ? "counter.selling" : "counter.closeTitle")}
      </button>
      <AskDialog
        open={asking}
        title={t("counter.closeAsk", { cash: baht(counted ?? "0") })}
        body={t("counter.closeAskBody")}
        stay={t("counter.closeStay")}
        go={t("counter.closeTitle")}
        onStay={() => setAsking(false)}
        onGo={send}
      />
    </section>
  );
}

function Rows({ title, rows }: { title: string; rows: ShiftRow[] }) {
  return (
    <section>
      <h3 className={cn(HEAD, "pb-1")}>{title}</h3>
      <dl>
        {rows.map((row) => (
          <div key={row.label} className={cn("flex items-baseline justify-between gap-4 border-t border-[var(--border)] py-2", row.strong && "font-semibold")}>
            <dt>{row.label}</dt>
            <dd className="tnum">{row.minus ? "−" : ""}{baht(row.value)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const RESULT = { exact: "counter.resultExact", short: "counter.resultShort", over: "counter.resultOver" } as const;

export function ShiftClosed({ shift, onDone }: { shift: ShiftFigures; onDone: () => void }) {
  const t = useT();
  const { kind, amount } = shiftResult(shift.difference ?? "0");
  return (
    <div className="wc-view-in flex min-h-0 flex-1 flex-col gap-5">
      <h3 role="status" className="flex items-center gap-3 text-[1.25rem] font-semibold text-[var(--success)]">
        <CircleCheck aria-hidden className="h-7 w-7" />
        {t("counter.closed")}
      </h3>
      {shift.repeated ? <p className="rounded-[var(--r-md)] bg-[var(--warning-subtle)] px-4 py-2.5 text-[var(--warning)]">{t("counter.closedBefore")}</p> : null}
      <div
        data-testid="shift-result"
        className={cn(
          "flex items-center justify-between gap-4 rounded-[var(--r-lg)] px-5 py-4",
          kind === "exact" ? "bg-[var(--success-subtle)] text-[var(--success)]" : "bg-[var(--warning-subtle)] text-[var(--warning)]",
        )}
      >
        <span className="text-[1.25rem] font-semibold">{t(RESULT[kind])}</span>
        {kind === "exact" ? null : <span className="tnum text-[2.75rem] font-bold leading-none">{baht(amount)}</span>}
      </div>
      <div className="grid grid-cols-2 gap-8 max-[767.98px]:grid-cols-1">
        <Rows title={t("counter.drawer")} rows={drawerRows(t, shift)} />
        <Rows title={t("counter.rest")} rows={otherRows(t, shift)} />
      </div>
      <button type="button" autoFocus className={cn(GO_PRESS, "min-h-[3rem] self-end px-10")} onClick={onDone}>
        {t("counter.closedDone")}
      </button>
    </div>
  );
}

function Body({ shift, blocked, waiting, onDone }: { shift: CounterShift | null; blocked: boolean; waiting: number; onDone: () => void }) {
  const t = useT();
  const [closed, setClosed] = React.useState<ShiftFigures | null>(null);
  if (closed) return <ShiftClosed shift={closed} onDone={onDone} />;
  if (!shift) return <p className="py-8 text-center text-[var(--muted)]">{t("counter.shiftGone")}</p>;
  return (
    <div className="grid grid-cols-2 gap-8 max-[1023.98px]:grid-cols-1">
      <Moves shift={shift} />
      <CloseForm shiftId={shift.id} blocked={blocked ? t("counter.closeUnsure") : undefined} waiting={waiting} onClosed={setClosed} />
    </div>
  );
}

/** The shift of who is at the till: cash in and out, and the count at the end. */
export function ShiftDialog({
  open,
  shift,
  blocked,
  waiting,
  onOpenChange,
}: {
  open: boolean;
  shift: CounterShift | null;
  /** a bill may be sold already: it belongs to this shift, so it is finished first */
  blocked: boolean;
  /** bills that are not sold yet */
  waiting: number;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t("counter.shift")}
        description={shift ? t("counter.shiftSince", { time: timeOf(shift.opened_at), cash: baht(shift.opening_cash) }) : undefined}
        className={cn(DIALOG, "wc-counter-list max-h-[calc(100dvh-2*var(--env-banner-h)-1.5rem)] w-[min(66rem,94vw)] gap-5")}
      >
        <Body shift={shift} blocked={blocked} waiting={waiting} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
