"use client";

import * as React from "react";
import { Printer } from "lucide-react";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ErrorState, LoadingState } from "@/components/ui/states";
import type { CounterRecent } from "@/lib/api/schemas/counter-sales";
import { compareDecimals, isZero } from "@/lib/decimal";
import { formatDocDate, businessDayAndTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useRecentSales } from "@/lib/query/counter-sales";
import { cn } from "@/lib/utils";
import { baht, DIALOG, PRESS, TALL_DIALOG } from "./parts";
import { ReceiptPaper } from "./receipt-paper";

function Sales({ admin, onPrint, onRefund }: { admin: boolean; onPrint: (saleId: number) => Promise<void>; onRefund?: (receipt: string) => void }) {
  const { t, locale } = useI18n();
  const sales = useRecentSales();
  const [shown, setShown] = React.useState<CounterRecent | null>(null);
  const [printing, setPrinting] = React.useState<number | null>(null);
  const [failed, setFailed] = React.useState("");
  const today = businessDayAndTime(new Date().toISOString())?.day;

  const print = async (sale: CounterRecent) => {
    setPrinting(sale.id);
    setFailed("");
    try {
      await onPrint(sale.id);
    } catch {
      setFailed(t("counter.recentPrintFailed", { number: sale.receipt_number }));
    } finally {
      setPrinting(null);
    }
  };

  if (sales.isError) return <ErrorState error={sales.error} onRetry={() => void sales.refetch()} />;
  if (!sales.data) return <LoadingState label={t("common.loading")} />;
  if (!sales.data.length) return <p className="py-10 text-center text-[var(--muted)]">{t("counter.recentNone")}</p>;
  return (
    <>
      {failed ? (
        <p role="alert" className="flex-none rounded-[var(--r-md)] bg-[var(--danger-subtle)] px-4 py-2.5 text-[var(--danger)]">
          {failed}
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1 gap-5 max-[1023.98px]:flex-col max-[1023.98px]:overflow-y-auto">
        <ul aria-label={t("counter.recent")} className="wc-counter-list min-h-0 min-w-0 flex-1 overflow-y-auto pr-1 max-[1023.98px]:flex-none max-[1023.98px]:overflow-visible">
          {sales.data.map((sale) => {
            const at = businessDayAndTime(sale.sold_at);
            const open = shown?.id === sale.id;
            return (
              <li
                key={sale.id}
                className={cn(
                  "flex min-h-[4.25rem] flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--border)] px-3 py-2.5 transition-colors duration-200",
                  open && "bg-[var(--accent-subtle)]",
                )}
              >
                <span className="min-w-0 flex-1 basis-40">
                  <span className="tnum block font-medium">
                    {at && at.day !== today ? `${formatDocDate(at.day, locale)} ` : ""}
                    {t("counter.recentTime", { time: at?.time ?? "" })} · {sale.receipt_number}
                  </span>
                  <span className={cn("block text-[0.9375rem]", sale.voided ? "text-[var(--danger)]" : "text-[var(--muted)]")}>
                    {[
                      sale.voided ? t("counter.recentVoided") : null,
                      t(sale.payment_method === "CASH" ? "counter.cash" : "counter.transfer"),
                      sale.cash_change === null ? null : t("counter.recentChange", { change: baht(sale.cash_change) }),
                      isZero(sale.refunded) ? null : t("counter.recentRefunded", { amount: baht(sale.refunded) }),
                      admin ? sale.sold_by : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <span className={cn("tnum flex-none text-[1.1875rem] font-semibold", sale.voided && "text-[var(--muted)] line-through")}>{baht(sale.amount_due)}</span>
                <span className="flex flex-none flex-wrap gap-2">
                  {onRefund && !sale.voided && compareDecimals(sale.refunded, sale.amount_due) < 0 ? (
                    <button type="button" className={cn(PRESS, "min-h-11 px-3.5")} aria-label={t("counter.recentRefund", { number: sale.receipt_number })} onClick={() => onRefund(sale.receipt_number)}>
                      {t("counter.refund")}
                    </button>
                  ) : null}
                  <button type="button" className={cn(PRESS, "min-h-11 px-3.5")} aria-expanded={open} onClick={() => setShown(open ? null : sale)}>
                    {open ? t("counter.hideReceipt") : t("counter.showReceipt")}
                  </button>
                  <button
                    type="button"
                    className={cn(PRESS, "flex min-h-11 items-center gap-2 px-3.5")}
                    disabled={printing !== null}
                    aria-label={t("counter.recentPrint", { number: sale.receipt_number })}
                    onClick={() => void print(sale)}
                  >
                    <Printer aria-hidden className="h-5 w-5" />
                    {t("counter.printAgain")}
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
        {shown ? (
          <div className="wc-view-in flex min-h-0 flex-none justify-center">
            <ReceiptPaper key={shown.id} saleId={shown.id} number={shown.receipt_number} className="w-[min(100%,28rem)] min-[1024px]:w-[max(28rem,380px)]" />
          </div>
        ) : null}
      </div>
    </>
  );
}

/** The last sales, from the server: what was sold is there whatever happened to this tab. */
export function RecentSales({
  open,
  admin,
  onOpenChange,
  onPrint,
  onRefund,
}: {
  open: boolean;
  admin: boolean;
  onOpenChange: (open: boolean) => void;
  onPrint: (saleId: number) => Promise<void>;
  /** left out while no shift is open: money can't leave a drawer nobody counted */
  onRefund?: (receipt: string) => void;
}) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t("counter.recent")}
        description={t(admin ? "counter.recentLedeAdmin" : "counter.recentLede")}
        className={cn(DIALOG, TALL_DIALOG, "w-[min(72rem,94vw)]")}
      >
        <Sales admin={admin} onPrint={onPrint} onRefund={onRefund} />
      </DialogContent>
    </Dialog>
  );
}
