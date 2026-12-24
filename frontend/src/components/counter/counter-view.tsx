"use client";

import * as React from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { BadgePercent, ChevronLeft, CirclePause, Coins, ReceiptText, ScanBarcode, Store, Trash2, Undo2 } from "lucide-react";
import { flushSync } from "react-dom";

import { UserMenu } from "@/components/shell/user-menu";
import { useSession } from "@/components/session-provider";
import { ErrorState } from "@/components/ui/states";
import { isApiError } from "@/lib/api/errors";
import type { CounterProduct } from "@/lib/api/schemas/counter-sales";
import { isAdmin } from "@/lib/auth/permissions";
import {
  addProduct,
  billTotal,
  change,
  changeUnit,
  discountOf,
  discountTotal,
  goodsTotal,
  needsApproval,
  newBill,
  refreshed,
  removeLine,
  setCount,
  setDiscount,
  step,
  toSale,
  type Bill,
} from "@/lib/counter-bill";
import { useCounterState } from "@/lib/counter-store";
import { compareDecimals } from "@/lib/decimal";
import { businessDayAndTime } from "@/lib/format";
import { useLeaveGuard } from "@/lib/hooks/use-leave-guard";
import { useT } from "@/lib/i18n/client";
import { usePrintPdf } from "@/lib/pdf/print";
import { counterBasket, counterReceipt, counterRefundSlip, findCounterProducts, useCounterStart, useSell } from "@/lib/query/counter-sales";
import { queryKeys } from "@/lib/query/keys";
import { cn } from "@/lib/utils";
import { ApprovalDialog } from "./approval-form";
import { AskDialog } from "./ask-dialog";
import { BillTable } from "./bill-table";
import { CustomerDialog } from "./customer-dialog";
import { DiscountDialog } from "./discount-dialog";
import { baht, CARD, isUnsure, PRESS, refusal } from "./parts";
import { PayPanel, type PayButton } from "./pay-panel";
import { QuickEditor } from "./quick-editor";
import { QuickProducts } from "./quick-products";
import { RecentSales } from "./recent-sales";
import { RefundDialog } from "./refund-dialog";
import { SaleDone, type Printing } from "./sale-done";
import { ScanField } from "./scan-field";
import { ShiftDialog } from "./shift-dialog";
import { ShiftGate } from "./shift-gate";

/** A scanner types this fast; nobody does, six keys in a row. */
const SCAN_GAP_MS = 50;
const SCAN_LENGTH = 6;

const HEAD_PRESS = cn(
  PRESS,
  "flex h-10 flex-none items-center gap-2 border-transparent bg-transparent px-3 text-[0.9375rem] text-[var(--muted)] hover:border-transparent hover:text-[var(--accent)] max-[767.98px]:px-2.5",
);

/** The keys of the last scan, wherever the cursor was, and the bill as it was before them. */
interface Burst {
  text: string;
  at: number;
  before: Bill;
}

export function CounterView() {
  const t = useT();
  const qc = useQueryClient();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const [{ bill, parked, done }, update] = useCounterState(user.id);
  const setBill = (next: (bill: Bill) => Bill) => update((s) => ({ ...s, bill: next(s.bill) }));

  const start = useCounterStart();
  const sell = useSell();
  const print = usePrintPdf();
  const scanRef = React.useRef<HTMLInputElement>(null);
  const cashRef = React.useRef<HTMLInputElement>(null);
  const payRef = React.useRef<HTMLButtonElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  const burst = React.useRef<Burst | null>(null);
  const sending = React.useRef(false);
  const doneAt = React.useRef(0);

  const [text, setText] = React.useState("");
  const [notice, setNotice] = React.useState("");
  /** lookups on their way: the bill is not complete before they are in */
  const [looking, setLooking] = React.useState(0);
  const [problem, setProblem] = React.useState<string[]>([]);
  /** what is open over the page */
  const [open, setOpen] = React.useState<"customer" | "buttons" | "recent" | "clear" | "shift" | "refund" | "discount" | "approve" | null>(null);
  /** the line the discount is for (null: the whole bill), and the receipt the refund starts with */
  const [discounted, setDiscounted] = React.useState<string | null>(null);
  const [refunded, setRefunded] = React.useState("");
  /** on its way to the server; the bill is kept as one without an answer until there is one */
  const [selling, setSelling] = React.useState(false);
  const [printed, setPrinted] = React.useState<{ id: number; printing: Printing } | null>(null);

  const total = billTotal(bill);
  const back = total ? change(bill, total) : null;
  const enough = bill.method === "TRANSFER" || (back !== null && compareDecimals(back, "0") >= 0);
  const locked = selling || bill.unsure;
  const leaving = useLeaveGuard(selling ? "hold" : done || bill.lines.length ? "ask" : null, selling || Boolean(done || bill.lines.length || parked.length));
  const walkIn = start.data?.walk_in_name ?? t("counter.walkIn");
  const promptpay = start.data?.promptpay ?? false;
  const shift = start.data?.shift ?? null;
  /** what is taken off without asking; an admin asks nobody */
  const allowed = admin ? null : (start.data?.cashier_discount_percent ?? "0");
  const waiting = total !== null && needsApproval(bill, allowed);
  const goods = goodsTotal(bill);
  /** nothing is sold without a shift, but what may be sold already has to be finished */
  const gate = start.data !== undefined && !shift && !done && !bill.unsure && !selling;

  const cannotPay = !bill.lines.length
    ? looking ? "counter.looking" : "counter.noLines"
    : looking
      ? "counter.looking"
      : !total
        ? goods ? "counter.discountCheck" : "counter.checkLines"
        : !waiting && !enough
          ? "counter.enterCash"
          : null;
  const button: PayButton = selling
    ? { label: t("counter.selling"), ready: false }
    : bill.unsure
      ? { label: t("counter.sendAgain"), ready: true }
      : cannotPay
        ? { label: t(cannotPay), ready: false }
        : { label: t(waiting ? "counter.approveAsk" : bill.method === "CASH" ? "counter.takeCash" : "counter.transferIn"), ready: true };

  const toScan = () => scanRef.current?.focus();
  const shut = () => setOpen(null);

  const add = (product: CounterProduct, unitId: number | null) => {
    setBill((b) => addProduct(b, product, unitId));
    setText("");
    setNotice("");
    setProblem([]);
    listRef.current?.scrollTo?.({ top: 0 });
    toScan();
  };

  const lookUp = async (search: string) => {
    setText("");
    setNotice("");
    setLooking((n) => n + 1);
    try {
      const { scanned, unit_id, products } = await findCounterProducts(search);
      const [only] = products;
      // figures that are only a part of another code are a bad scan, not a choice
      if (scanned || (products.length === 1 && (only.sku === search || !/^\d+$/.test(search)))) add(only, unit_id);
      else if (products.length) setText((now) => now || search);
      else setNotice(t("counter.notFound", { what: search }));
    } catch (error) {
      setNotice(`${search}: ${refusal(t, error).join(" ")}`);
    } finally {
      setLooking((n) => n - 1);
    }
  };

  /** New prices and units for the bill: after a refusal, or when it waited a while. */
  const refresh = async (of: Bill) => {
    if (!of.lines.length) return;
    try {
      const products = await counterBasket(of.lines.map((l) => l.product.id));
      setBill((b) => (b.id === of.id ? refreshed(b, products) : b));
    } catch {
      /* the server looks at the prices again when it sells */
    }
  };

  const paper = async (id: number) =>
    print(await qc.fetchQuery({ queryKey: queryKeys.counter.receipt(id), queryFn: () => counterReceipt(id), staleTime: Infinity }));
  const refundSlip = async (id: number) => print(await counterRefundSlip(id));
  const openRefund = (receipt: string) => {
    setRefunded(receipt);
    setOpen("refund");
  };
  const printReceipt = async (id: number) => {
    const say = (printing: Printing) => setPrinted((p) => (printing === "getting" || p?.id === id ? { id, printing } : p));
    say("getting");
    try {
      await paper(id);
      say("sent");
    } catch {
      say("failed");
    }
  };

  const pay = async () => {
    if (!button.ready || !total || sending.current) return;
    if (waiting && !bill.unsure) return setOpen("approve");
    sending.current = true;
    setSelling(true);
    setProblem([]);
    // before it leaves: should the page go away now, it comes back as a bill to send again, not as one to change
    setBill((b) => ({ ...b, unsure: true }));
    try {
      const sale = await sell.mutateAsync(toSale(bill, total));
      update((s) => ({ ...s, bill: newBill(), done: sale }));
      doneAt.current = performance.now();
      void printReceipt(sale.id);
    } catch (error) {
      if (isUnsure(error)) return setProblem([t("counter.errUnsure")]);
      // refused: nothing was sold, so the bill can be changed again. An approval that was refused is of no use.
      const refused = isApiError(error) && error.status === 403;
      setBill((b) => ({ ...b, unsure: false, ...(refused ? { approval: undefined } : {}) }));
      setSelling(false);
      setProblem(refusal(t, error));
      void start.refetch(); // the shift or the discount limit may be what changed
      await refresh(bill);
    } finally {
      sending.current = false;
      setSelling(false);
    }
  };

  const leaveDone = () => {
    update((s) => ({ ...s, done: null }));
    setProblem([]);
    setNotice("");
  };
  /** The key that sold, held a little long, must not take the change off the screen. */
  const next = () => {
    if (performance.now() - doneAt.current > 500) leaveDone();
  };

  const park = () => {
    update((s) => ({ ...s, bill: newBill(), parked: [...s.parked, { ...s.bill, parked_at: businessDayAndTime(new Date().toISOString())?.time }] }));
    setProblem([]);
    toScan();
  };
  const reopen = (waiting: Bill) => {
    const taken: Bill = { ...waiting, parked_at: undefined };
    update((s) => {
      const rest = s.parked.filter((b) => b.id !== waiting.id);
      const busy = s.bill.lines.length > 0;
      return { ...s, bill: taken, parked: busy ? [...rest, { ...s.bill, parked_at: businessDayAndTime(new Date().toISOString())?.time }] : rest };
    });
    leaveDone();
    if (taken.unsure) setProblem([t("counter.errUnsure")]);
    else void refresh(taken);
  };

  const onKey = React.useEffectEvent((e: KeyboardEvent) => {
    const at = e.target instanceof HTMLElement ? e.target : null;
    if (open || gate || leaving.asking || at?.closest("[role=dialog], [role=menu]")) return;
    if (e.key === "F9") {
      e.preventDefault();
      if (e.repeat) return;
      if (done) next();
      else void pay();
      return;
    }
    const field = at?.closest("input, textarea, select");
    const last = burst.current;
    const quick = last !== null && e.timeStamp - last.at < SCAN_GAP_MS;
    if (e.key === "Enter" && quick && last.text.length >= SCAN_LENGTH && field && field !== scanRef.current) {
      // a scan while the cursor was in a number field: undo what it typed there, then look it up
      e.preventDefault();
      e.stopPropagation();
      burst.current = null;
      setBill(() => last.before);
      toScan();
      void lookUp(last.text);
      return;
    }
    if (e.key.length !== 1 || e.key === " " || e.ctrlKey || e.metaKey || e.altKey) return;
    burst.current = quick ? { ...last, text: last.text + e.key, at: e.timeStamp } : { text: e.key, at: e.timeStamp, before: bill };
    if (field) return;
    // typed or scanned while a button had the cursor: it belongs in the scan field
    if (done) flushSync(leaveDone);
    toScan();
  });
  React.useEffect(() => {
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const askDiscount = (line: string | null) => {
    setDiscounted(line);
    setOpen("discount");
  };

  const shownProblem = problem.length ? problem : bill.unsure && !selling ? [t("counter.errUnsure")] : [];

  return (
    <div className="wc-counter bg-[var(--bg)] text-[1rem] leading-[1.45]">
      {/* one height, with or without bills put aside */}
      <header className="flex h-[3.75rem] flex-none items-center gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-5 max-[767.98px]:px-4">
        {admin ? (
          <Link
            href="/dashboard"
            aria-label={t("counter.backToApp")}
            className="grid h-11 w-11 flex-none place-items-center rounded-[var(--r-md)] text-[var(--muted)] transition-colors duration-200 hover:bg-[var(--surface-sunken)] hover:text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
          >
            <ChevronLeft aria-hidden className="h-6 w-6" />
          </Link>
        ) : null}
        <span aria-hidden className="grid h-10 w-10 flex-none place-items-center rounded-[var(--r-md)] bg-[var(--accent-subtle)] text-[var(--accent)]">
          <Store className="h-[1.375rem] w-[1.375rem]" />
        </span>
        <h1 className="flex-none text-[1.25rem] font-semibold">{t("counter.title")}</h1>
        <span className="flex-1" />
        {parked.length ? (
          <div role="group" aria-label={t("counter.parked")} className="wc-view-in wc-scrollbar-none flex min-w-0 items-center gap-2 overflow-x-auto px-1">
            <span className="flex-none text-[0.9375rem] text-[var(--muted)] max-[767.98px]:sr-only">{t("counter.parked")}</span>
            {parked.map((b) => (
              <button
                key={b.id}
                type="button"
                disabled={selling}
                className={cn(
                  PRESS,
                  "tnum h-10 flex-none whitespace-nowrap px-3.5 text-[0.9375rem]",
                  b.unsure ? "bg-[var(--warning-subtle)] text-[var(--warning)]" : "bg-[var(--accent-subtle)] text-[var(--accent)]",
                )}
                onClick={() => reopen(b)}
              >
                {t(b.unsure ? "counter.parkedUnsure" : "counter.parkedBill", { time: b.parked_at ?? "", n: b.lines.length })}
              </button>
            ))}
          </div>
        ) : null}
        <div className="flex flex-none">
          {shift ? (
            <>
              <button type="button" disabled={selling} className={HEAD_PRESS} onClick={() => setOpen("shift")}>
                <Coins aria-hidden className="h-5 w-5" />
                <span className="max-[767.98px]:sr-only">{t("counter.shift")}</span>
              </button>
              <button type="button" disabled={selling} className={HEAD_PRESS} onClick={() => openRefund("")}>
                <Undo2 aria-hidden className="h-5 w-5" />
                <span className="max-[767.98px]:sr-only">{t("counter.refund")}</span>
              </button>
            </>
          ) : null}
          <button type="button" className={HEAD_PRESS} onClick={() => setOpen("recent")}>
            <ReceiptText aria-hidden className="h-5 w-5" />
            <span className="max-[767.98px]:sr-only">{t("counter.recent")}</span>
          </button>
        </div>
        <div className="flex-none [&>button>span:last-child]:text-[0.9375rem]">
          <UserMenu />
        </div>
      </header>

      {done ? (
        <SaleDone
          key={done.id}
          sale={done}
          printing={printed?.id === done.id ? printed.printing : undefined}
          onPrint={() => void printReceipt(done.id)}
          onNext={next}
        />
      ) : gate ? (
        <ShiftGate />
      ) : (
        <main className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] gap-4 p-4 min-[1024px]:grid-cols-[minmax(0,1fr)_clamp(22rem,34%,36rem)] min-[1024px]:grid-rows-[minmax(0,1fr)] min-[1024px]:px-5">
          <section aria-label={t("counter.goods")} className="flex min-h-0 min-w-0 flex-col gap-3">
            <fieldset disabled={locked} className="min-w-0 flex-none">
              <ScanField inputRef={scanRef} text={text} notice={notice} onText={(v) => { setText(v); setNotice(""); }} onLookup={(s) => void lookUp(s)} onPick={add} />
            </fieldset>

            {start.isError ? (
              <ErrorState error={start.error} onRetry={() => void start.refetch()} compact />
            ) : (
              <QuickProducts products={start.data?.quick} disabled={locked} onPick={(p) => add(p, null)} onEdit={admin ? () => setOpen("buttons") : undefined} />
            )}

            <div className={cn(CARD, "flex min-h-0 flex-1 flex-col overflow-hidden")}>
              {bill.lines.length ? (
                <>
                  <fieldset disabled={locked} className="flex min-h-0 min-w-0 flex-1 flex-col">
                    <div ref={listRef} className="wc-counter-list wc-counter-bill @container min-h-0 flex-1 overflow-y-auto">
                      <BillTable
                        bill={bill}
                        act={{
                          count: (key, count) => setBill((b) => setCount(b, key, count)),
                          step: (key, by) => setBill((b) => step(b, key, by)),
                          unit: (key, unitId) => setBill((b) => changeUnit(b, key, unitId)),
                          remove: (key) => setBill((b) => removeLine(b, key)),
                          discount: askDiscount,
                          leave: toScan,
                        }}
                      />
                    </div>
                  </fieldset>
                  <div className="flex flex-none flex-wrap justify-between gap-2.5 border-t border-[var(--border)] px-4 py-2.5">
                    <button type="button" disabled={selling} className={cn(PRESS, "flex h-11 items-center gap-2 px-4")} onClick={park}>
                      <CirclePause aria-hidden className="h-5 w-5 text-[var(--muted)]" />
                      {t("counter.park")}
                    </button>
                    <button type="button" disabled={locked || !goods} className={cn(PRESS, "flex h-11 items-center gap-2 px-4")} onClick={() => askDiscount(null)}>
                      <BadgePercent aria-hidden className={cn("h-5 w-5", bill.discount ? "text-[var(--accent)]" : "text-[var(--muted)]")} />
                      {t("counter.discountBill")}
                      {bill.discount && goods ? <span className="tnum text-[var(--accent)]">−{baht(discountOf(bill.discount, goods))}</span> : null}
                    </button>
                    <button
                      type="button"
                      disabled={locked}
                      className={cn(PRESS, "flex h-11 items-center gap-2 border-transparent bg-transparent px-4 text-[var(--danger)] hover:border-transparent hover:bg-[var(--danger-subtle)]")}
                      onClick={() => setOpen("clear")}
                    >
                      <Trash2 aria-hidden className="h-5 w-5" />
                      {t("counter.clear")}
                    </button>
                  </div>
                </>
              ) : (
                <div className="wc-view-in flex min-h-64 flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
                  <span aria-hidden className="mb-2 grid h-24 w-24 place-items-center rounded-[var(--r-full)] bg-[var(--accent-subtle)] text-[var(--accent)]">
                    <ScanBarcode strokeWidth={1.5} className="h-12 w-12" />
                  </span>
                  <p className="text-[1.25rem] font-semibold">{t("counter.emptyTitle")}</p>
                  <p className="text-[var(--muted)]">{t("counter.emptyBody")}</p>
                </div>
              )}
            </div>
          </section>

          <PayPanel
            bill={bill}
            total={total}
            waiting={waiting}
            vatRate={start.data?.vat_rate ?? null}
            promptpay={promptpay}
            walkIn={walkIn}
            button={button}
            busy={selling}
            problem={shownProblem}
            cashRef={cashRef}
            payRef={payRef}
            onCustomer={() => setOpen("customer")}
            onNoCustomer={() => setBill((b) => ({ ...b, customer: null }))}
            onMethod={(method) => setBill((b) => ({ ...b, method }))}
            onCash={(cash) => setBill((b) => ({ ...b, cash }))}
            onPay={() => void pay()}
          />
        </main>
      )}

      <CustomerDialog
        open={open === "customer"}
        walkIn={walkIn}
        onOpenChange={shut}
        onChoose={(customer) => {
          setBill((b) => ({ ...b, customer: customer && { id: customer.id, name: customer.name } }));
          shut();
        }}
      />
      <QuickEditor open={open === "buttons"} products={start.data?.quick ?? []} chosen={start.data?.quick_chosen ?? false} onOpenChange={shut} />
      <RecentSales open={open === "recent"} admin={admin} onOpenChange={shut} onPrint={paper} onRefund={shift ? openRefund : undefined} />
      <RefundDialog open={open === "refund"} receipt={refunded} admin={admin} onOpenChange={shut} onPrint={refundSlip} />
      <ShiftDialog
        open={open === "shift"}
        shift={shift}
        blocked={bill.unsure || parked.some((b) => b.unsure)}
        waiting={(bill.lines.length ? 1 : 0) + parked.length}
        onOpenChange={shut}
      />
      <DiscountDialog
        open={open === "discount"}
        bill={bill}
        line={discounted}
        percent={allowed}
        onOpenChange={shut}
        onUse={(discount) => {
          setBill((b) => setDiscount(b, discounted, discount));
          setProblem([]);
          shut();
        }}
      />
      <ApprovalDialog
        open={open === "approve"}
        ask={{ purpose: "DISCOUNT", client_request_id: bill.id, amount: discountTotal(bill) }}
        onOpenChange={shut}
        onApproved={({ approval, approved_by }) => {
          setBill((b) => ({ ...b, approval: { note: approval, by: approved_by, amount: discountTotal(b) } }));
          setProblem([]);
          shut();
        }}
      />
      <AskDialog
        open={open === "clear"}
        title={t("counter.clearTitle")}
        body={t("counter.clearBody", { n: bill.lines.length })}
        stay={t("counter.clearStay")}
        go={t("counter.clear")}
        onStay={shut}
        onGo={() => {
          update((s) => ({ ...s, bill: newBill() }));
          setProblem([]);
          shut();
        }}
      />
      <AskDialog
        open={leaving.asking}
        title={t("counter.leaveTitle")}
        body={t(done ? "counter.leaveDone" : bill.unsure ? "counter.leaveUnsure" : bill.method === "TRANSFER" ? "counter.leaveTransfer" : "counter.leaveCash")}
        stay={t("counter.leaveStay")}
        go={t("counter.leaveGo")}
        onStay={leaving.stay}
        onGo={leaving.leave}
      />
    </div>
  );
}
