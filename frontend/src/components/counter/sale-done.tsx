"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleCheck, Printer, TriangleAlert } from "lucide-react";

import { PdfPages } from "@/components/documents/doc-preview";
import { ErrorState, LoadingState } from "@/components/ui/states";
import type { CounterSale } from "@/lib/api/schemas/counter-sales";
import { useT } from "@/lib/i18n/client";
import { counterReceipt } from "@/lib/query/counter-sales";
import { queryKeys } from "@/lib/query/keys";
import { cn } from "@/lib/utils";
import { baht, CARD, MAIN_PRESS, PRESS } from "./parts";

export type Printing = "getting" | "sent" | "failed";

function Receipt({ sale }: { sale: CounterSale }) {
  const t = useT();
  const file = useQuery({ queryKey: queryKeys.counter.receipt(sale.id), queryFn: () => counterReceipt(sale.id), staleTime: Infinity });
  return (
    <section aria-label={t("counter.receipt")} className={cn(CARD, "wc-view-in flex max-h-full w-[min(100%,30rem)] flex-none flex-col overflow-y-auto bg-[var(--surface-sunken)]")}>
      {file.isError ? (
        <ErrorState error={file.error} onRetry={() => void file.refetch()} className="m-4" />
      ) : file.data ? (
        <PdfPages blob={file.data} zoom={1.3} label={sale.receipt_number} />
      ) : (
        <LoadingState label={t("common.loading")} className="m-4" />
      )}
    </section>
  );
}

/** What the server recorded, in figures that can be read from the other side of the counter. */
export function SaleDone({
  sale,
  printing,
  onPrint,
  onNext,
}: {
  sale: CounterSale;
  printing: Printing;
  onPrint: () => void;
  onNext: () => void;
}) {
  const t = useT();
  const [shown, setShown] = React.useState(false);
  const cash = sale.cash_change !== null && sale.cash_received !== null;
  return (
    <main className="wc-view-in flex min-h-0 flex-1 flex-wrap items-center justify-center gap-8 overflow-y-auto px-6 py-8">
      <section className={cn(CARD, "flex w-[min(100%,36rem)] flex-none flex-col gap-6 p-10 max-[767.98px]:p-6")}>
        <h2 className="flex items-center gap-3 text-[1.375rem] font-semibold text-[var(--success)]" role="status">
          <CircleCheck aria-hidden className="h-8 w-8 flex-none" />
          {t("counter.done")}
        </h2>
        {sale.repeated ? (
          <p role="alert" className="flex gap-2 rounded-[var(--r-md)] bg-[var(--warning-subtle)] px-4 py-3 text-[var(--warning)]">
            <TriangleAlert aria-hidden className="mt-0.5 h-5 w-5 flex-none" />
            {sale.differs ? t("counter.doneDiffers") : t("counter.doneRepeated")}
          </p>
        ) : null}
        <div>
          <div className="text-[1.125rem] text-[var(--muted)]">{cash ? t("counter.giveChange") : t("counter.transferTaken")}</div>
          <div data-testid="counter-done-amount" className="tnum text-[5.5rem] font-bold leading-[1.05] tracking-[-0.025em] max-[767.98px]:text-[4rem]">
            {baht(cash ? (sale.cash_change ?? "0") : sale.amount_due)}
          </div>
          <div className="tnum mt-1.5 text-[var(--muted)]">
            {cash ? t("counter.receivedFrom", { cash: baht(sale.cash_received ?? "0"), total: baht(sale.amount_due) }) : t("counter.noChange")}
          </div>
        </div>
        <ul className="flex flex-col gap-1.5 border-t border-[var(--border)] pt-4 text-[var(--muted)]">
          <li>{t("counter.factStock")}</li>
          <li>{t("counter.factDocuments", { invoice: sale.invoice_number, receipt: sale.receipt_number })}</li>
          {sale.in_ledger ? <li>{t("counter.factLedger")}</li> : null}
          <li role="status" className={printing === "failed" ? "text-[var(--danger)]" : undefined}>
            {printing === "getting" ? t("counter.printGetting") : printing === "sent" ? t("counter.printSent") : t("counter.printFailed")}
          </li>
        </ul>
        <div className="grid grid-cols-2 gap-3">
          <button type="button" autoFocus className={cn(MAIN_PRESS, "col-span-full")} aria-keyshortcuts="F9" onClick={onNext}>
            {t("counter.next")}
            <kbd aria-hidden className="rounded-[var(--r-sm)] border border-current px-2 py-0.5 text-[0.875rem] font-medium opacity-80">
              F9
            </kbd>
          </button>
          <button type="button" className={cn(PRESS, "min-h-[3.25rem]")} aria-expanded={shown} onClick={() => setShown((s) => !s)}>
            {shown ? t("counter.hideReceipt") : t("counter.showReceipt")}
          </button>
          <button type="button" className={cn(PRESS, "flex min-h-[3.25rem] items-center justify-center gap-2")} disabled={printing === "getting"} onClick={onPrint}>
            <Printer aria-hidden className="h-5 w-5" />
            {t("counter.printAgain")}
          </button>
        </div>
      </section>
      {shown ? <Receipt sale={sale} /> : null}
    </main>
  );
}
