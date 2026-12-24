"use client";

import * as React from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ScanBarcode } from "lucide-react";
import { flushSync } from "react-dom";

import { UserMenu } from "@/components/shell/user-menu";
import { useSession } from "@/components/session-provider";
import { ErrorState } from "@/components/ui/states";
import type { CounterProduct, CounterSale } from "@/lib/api/schemas/counter-sales";
import { isAdmin } from "@/lib/auth/permissions";
import {
  addProduct,
  billTotal,
  change,
  changeUnit,
  newBill,
  refreshed,
  removeLine,
  setCount,
  step,
  toSale,
  type Bill,
} from "@/lib/counter-bill";
import { useCounterState } from "@/lib/counter-store";
import { compareDecimals } from "@/lib/decimal";
import { businessDayAndTime } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import { usePrintPdf } from "@/lib/pdf/print";
import { counterBasket, counterReceipt, findCounterProducts, useCounterStart, useSell } from "@/lib/query/counter-sales";
import { queryKeys } from "@/lib/query/keys";
import { cn } from "@/lib/utils";
import { BillTable } from "./bill-table";
import { CustomerDialog } from "./customer-dialog";
import { baht, CARD, isUnsure, PRESS, refusal } from "./parts";
import { PayPanel, type PayButton } from "./pay-panel";
import { SaleDone, type Printing } from "./sale-done";
import { ScanField } from "./scan-field";

/** A scanner types this fast; nobody does, six keys in a row. */
const SCAN_GAP_MS = 50;
const SCAN_LENGTH = 6;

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
  const [{ bill, parked }, update] = useCounterState(user.id);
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
  const [choosing, setChoosing] = React.useState(false);
  const [done, setDone] = React.useState<{ sale: CounterSale; printing: Printing } | null>(null);

  const total = billTotal(bill);
  const back = total ? change(bill, total) : null;
  const enough = bill.method === "TRANSFER" || (back !== null && compareDecimals(back, "0") >= 0);
  const locked = sell.isPending || bill.unsure;
  const walkIn = start.data?.walk_in_name ?? t("counter.walkIn");
  const promptpay = start.data?.promptpay ?? false;

  const button: PayButton = sell.isPending
    ? { label: t("counter.selling"), ready: false }
    : bill.unsure
      ? { label: t("counter.sendAgain"), ready: true }
      : !bill.lines.length
        ? { label: looking ? t("counter.looking") : t("counter.noLines"), ready: false }
        : looking
          ? { label: t("counter.looking"), ready: false }
          : !total
            ? { label: t("counter.checkLines"), ready: false }
            : !enough
              ? { label: t("counter.enterCash"), ready: false }
              : { label: bill.method === "CASH" ? t("counter.takeCash") : t("counter.transferIn"), ready: true };

  const toScan = () => scanRef.current?.focus();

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

  const printReceipt = async (sale: CounterSale) => {
    const say = (printing: Printing) => setDone((d) => (d?.sale.id === sale.id ? { ...d, printing } : d));
    say("getting");
    try {
      print(await qc.fetchQuery({ queryKey: queryKeys.counter.receipt(sale.id), queryFn: () => counterReceipt(sale.id), staleTime: Infinity }));
      say("sent");
    } catch {
      say("failed");
    }
  };

  const pay = async () => {
    if (!button.ready || !total || sending.current) return;
    sending.current = true;
    setProblem([]);
    try {
      const sale = await sell.mutateAsync(toSale(bill, total));
      update((s) => ({ ...s, bill: newBill() }));
      doneAt.current = performance.now();
      setDone({ sale, printing: "getting" });
      void printReceipt(sale);
    } catch (error) {
      if (isUnsure(error)) {
        setBill((b) => ({ ...b, unsure: true }));
        return setProblem([t("counter.errUnsure")]);
      }
      // refused: nothing was sold, so the bill can be changed again
      setBill((b) => ({ ...b, unsure: false }));
      setProblem(refusal(t, error));
      await refresh(bill);
    } finally {
      sending.current = false;
    }
  };

  const leaveDone = () => {
    setDone(null);
    setProblem([]);
    setNotice("");
  };
  /** The key that sold, held a little long, must not take the change off the screen. */
  const next = () => {
    if (performance.now() - doneAt.current > 500) leaveDone();
  };

  const park = () => {
    update((s) => ({ bill: newBill(), parked: [...s.parked, { ...s.bill, parked_at: businessDayAndTime(new Date().toISOString())?.time }] }));
    setProblem([]);
    toScan();
  };
  const reopen = (waiting: Bill) => {
    const taken: Bill = { ...waiting, parked_at: undefined };
    update((s) => {
      const rest = s.parked.filter((b) => b.id !== waiting.id);
      const busy = s.bill.lines.length > 0;
      return { bill: taken, parked: busy ? [...rest, { ...s.bill, parked_at: businessDayAndTime(new Date().toISOString())?.time }] : rest };
    });
    leaveDone();
    if (taken.unsure) setProblem([t("counter.errUnsure")]);
    else void refresh(taken);
  };

  const onKey = React.useEffectEvent((e: KeyboardEvent) => {
    const at = e.target instanceof HTMLElement ? e.target : null;
    if (at?.closest("[role=dialog], [role=menu]")) return;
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

  const loadingQuick = start.isLoading;
  const shownProblem = problem.length ? problem : bill.unsure && !sell.isPending ? [t("counter.errUnsure")] : [];

  return (
    <div className="wc-counter bg-[var(--bg)] text-[1rem] leading-[1.45]">
      <header className="flex flex-none flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--border)] bg-[var(--surface)] px-6 py-2 max-[767.98px]:px-4">
        {isAdmin(user.role) ? (
          <Link href="/dashboard" aria-label={t("counter.backToApp")} className={cn(PRESS, "grid h-11 w-11 place-items-center")}>
            <ChevronLeft aria-hidden className="h-5 w-5" />
          </Link>
        ) : null}
        <h1 className="text-[1.25rem] font-semibold">{t("counter.title")}</h1>
        <span className="flex-1" />
        {parked.length ? (
          <div role="group" aria-label={t("counter.parked")} className="wc-view-in flex flex-wrap items-center gap-2">
            <span className="text-[0.9375rem] text-[var(--muted)]">{t("counter.parked")}</span>
            {parked.map((b) => (
              <button
                key={b.id}
                type="button"
                disabled={sell.isPending}
                className={cn(
                  PRESS,
                  "tnum h-11 px-3.5 text-[0.9375rem]",
                  b.unsure ? "bg-[var(--warning-subtle)] text-[var(--warning)]" : "bg-[var(--accent-subtle)] text-[var(--accent)]",
                )}
                onClick={() => reopen(b)}
              >
                {t(b.unsure ? "counter.parkedUnsure" : "counter.parkedBill", { time: b.parked_at ?? "", n: b.lines.length })}
              </button>
            ))}
          </div>
        ) : null}
        <div className="[&>button>span:last-child]:text-[0.9375rem]">
          <UserMenu />
        </div>
      </header>

      {done ? (
        <SaleDone key={done.sale.id} sale={done.sale} printing={done.printing} onPrint={() => void printReceipt(done.sale)} onNext={next} />
      ) : (
        <main className="flex min-h-0 flex-1 flex-wrap items-stretch gap-4 px-6 pb-6 pt-4 max-[767.98px]:px-4">
          <section aria-label={t("counter.goods")} className="flex min-h-0 min-w-[min(100%,20rem)] flex-[2.2_1_36rem] flex-col gap-4 min-[1024px]:h-full">
            <fieldset disabled={locked} className="flex min-w-0 flex-none flex-col gap-2">
              <ScanField inputRef={scanRef} text={text} onText={(v) => { setText(v); setNotice(""); }} onLookup={(s) => void lookUp(s)} onPick={add} />
              <p role="status" className={cn("text-[var(--danger)]", !notice && "sr-only")}>
                {notice}
              </p>
            </fieldset>

            {start.isError ? (
              <ErrorState error={start.error} onRetry={() => void start.refetch()} compact />
            ) : (
              <div
                role="group"
                aria-label={t("counter.quick")}
                className="grid flex-none grid-cols-[repeat(auto-fit,minmax(min(9rem,45%),1fr))] gap-2.5"
              >
                {loadingQuick
                  ? Array.from({ length: 6 }, (_, i) => <div key={i} aria-hidden className={cn(CARD, "wc-skeleton-in min-h-[4.75rem]")} />)
                  : start.data?.quick.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        disabled={locked}
                        className={cn(PRESS, "flex min-h-[4.75rem] flex-col justify-between gap-1 border-[var(--border)] px-3 py-2.5 text-left")}
                        onClick={() => add(p, null)}
                      >
                        <span className="line-clamp-2 text-[0.9375rem] leading-[1.3]">{p.name}</span>
                        <span className="tnum text-[0.875rem] font-normal text-[var(--muted)]">
                          {p.price ? baht(p.price) : ""} / {p.unit_name}
                        </span>
                      </button>
                    ))}
              </div>
            )}

            <div className={cn(CARD, "flex min-h-0 flex-1 flex-col overflow-hidden")}>
              {bill.lines.length ? (
                <>
                  <fieldset disabled={locked} className="flex min-h-0 min-w-0 flex-1 flex-col">
                    <div ref={listRef} className="@container min-h-0 flex-1 overflow-y-auto">
                      <BillTable
                        bill={bill}
                        act={{
                          count: (key, count) => setBill((b) => setCount(b, key, count)),
                          step: (key, by) => setBill((b) => step(b, key, by)),
                          unit: (key, unitId) => setBill((b) => changeUnit(b, key, unitId)),
                          remove: (key) => setBill((b) => removeLine(b, key)),
                          leave: toScan,
                        }}
                      />
                    </div>
                  </fieldset>
                  <div className="flex flex-none flex-wrap gap-2.5 border-t border-[var(--border)] px-5 py-3.5">
                    <button type="button" disabled={sell.isPending} className={cn(PRESS, "h-11 px-4")} onClick={park}>
                      {t("counter.park")}
                    </button>
                    <button
                      type="button"
                      disabled={locked}
                      className={cn(PRESS, "h-11 border-transparent bg-transparent px-4 text-[var(--danger)]")}
                      onClick={() => {
                        update((s) => ({ ...s, bill: newBill() }));
                        setProblem([]);
                        toScan();
                      }}
                    >
                      {t("counter.clear")}
                    </button>
                  </div>
                </>
              ) : (
                <div className="wc-view-in flex min-h-64 flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
                  <ScanBarcode aria-hidden strokeWidth={1.25} className="h-16 w-16 text-[var(--faint)]" />
                  <p className="text-[1.25rem] font-semibold">{t("counter.emptyTitle")}</p>
                  <p className="text-[var(--muted)]">{t("counter.emptyBody")}</p>
                </div>
              )}
            </div>
          </section>

          <PayPanel
            bill={bill}
            total={total}
            vatRate={start.data?.vat_rate ?? null}
            promptpay={promptpay}
            walkIn={walkIn}
            button={button}
            busy={sell.isPending}
            problem={shownProblem}
            cashRef={cashRef}
            payRef={payRef}
            onCustomer={() => setChoosing(true)}
            onNoCustomer={() => setBill((b) => ({ ...b, customer: null }))}
            onMethod={(method) => setBill((b) => ({ ...b, method }))}
            onCash={(cash) => setBill((b) => ({ ...b, cash }))}
            onPay={() => void pay()}
          />
        </main>
      )}

      <CustomerDialog
        open={choosing}
        walkIn={walkIn}
        onOpenChange={setChoosing}
        onChoose={(customer) => {
          setBill((b) => ({ ...b, customer: customer && { id: customer.id, name: customer.name } }));
          setChoosing(false);
        }}
      />
    </div>
  );
}
