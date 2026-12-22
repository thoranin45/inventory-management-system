"use client";

import * as React from "react";

import { EmptyState, ErrorState, Skeleton } from "@/components/ui/states";
import type { DailyInOut } from "@/lib/api/schemas/inventory-movements";
import { formatDisplayDate } from "@/lib/business-date";
import { isZero, ratio, sumDecimals, type DecimalString } from "@/lib/decimal";
import { formatCount, formatQty } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { DAILY_IN_OUT_DAYS, useDailyInOut } from "@/lib/query/hooks";
import { cn } from "@/lib/utils";

export interface FlowDay {
  date: string;
  in: DecimalString;
  out: DecimalString;
}

const IN = "var(--chart-1)";
const OUT = "var(--chart-2)";

/** Position on the chart only; every number people read keeps its exact decimal text. */
const plot = (value: DecimalString) => ratio(value, "1");

/** A round step (1, 2 or 5 times a power of ten) that needs at most three lines on the taller side. */
export function axisStep(largest: number, whole: boolean): number {
  const rough = largest / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((n) => n * power).find((n) => n >= rough * 0.999) ?? 10 * power;
  return whole ? Math.max(1, step) : step;
}

const tickText = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 3 });

/**
 * Stock in above the line, stock out below it, one column per business day on
 * one shared scale. Pointer, touch and arrow keys show a day's numbers, and
 * the table holds all of them.
 */
export function FlowChart({ days, whole, format }: { days: FlowDay[]; whole: boolean; format: (value: DecimalString) => string }) {
  const { t, locale } = useI18n();
  const [active, setActive] = React.useState<number | null>(null);

  const highest = Math.max(...days.map((day) => plot(day.in)));
  const lowest = Math.max(...days.map((day) => plot(day.out)));
  const step = axisStep(Math.max(highest, lowest), whole);
  const above = Math.ceil(highest / step - 1e-9);
  const below = Math.ceil(lowest / step - 1e-9);
  const lines = above + below;
  const share = (value: DecimalString) => `${(plot(value) / step / lines) * 100}%`;
  const zero = (above / lines) * 100;

  const last = days.length - 1;
  const shown = active === null ? null : days[active];
  const middle = active === null ? 0 : ((active + 0.5) / days.length) * 100;
  const dayText = (day: FlowDay) => t("stockFlow.dayValues", { date: formatDisplayDate(day.date, locale), in: format(day.in), out: format(day.out) });
  const onKeyDown = (event: React.KeyboardEvent) => {
    const from = active ?? last;
    const to = { ArrowLeft: from - 1, ArrowDown: from - 1, ArrowRight: from + 1, ArrowUp: from + 1, Home: 0, End: last }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    setActive(Math.min(last, Math.max(0, to)));
  };

  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-[12.5px]">
        {([["in", IN], ["out", OUT]] as const).map(([side, color]) => (
          <li key={side} className="flex items-center gap-2">
            <i aria-hidden className="h-[10px] w-[10px] rounded-[3px]" style={{ background: color }} />
            <span className="text-[var(--muted)]">{t(`stockFlow.${side}`)}</span>
            <span className="qty font-semibold">{format(sumDecimals(days.map((day) => day[side])))}</span>
          </li>
        ))}
      </ul>

      <div className="flex gap-2">
        <div aria-hidden className="relative h-[168px] w-[44px] flex-none">
          {Array.from({ length: lines + 1 }, (_, i) => (
            <span
              key={i}
              className="qty absolute right-0 -translate-y-1/2 text-[11px] leading-none text-[var(--faint)]"
              style={{ top: `${(i / lines) * 100}%` }}
            >
              {tickText(Math.abs(above - i) * step)}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <div
            role="slider"
            tabIndex={0}
            aria-label={t("stockFlow.pickDay")}
            aria-valuemin={1}
            aria-valuemax={days.length}
            aria-valuenow={(active ?? last) + 1}
            aria-valuetext={dayText(days[active ?? last])}
            onKeyDown={onKeyDown}
            onFocus={() => setActive((now) => now ?? last)}
            onBlur={() => setActive(null)}
            // a finger "leaves" as soon as it is lifted: the day it tapped stays shown until the chart loses focus
            onPointerLeave={(event) => event.pointerType === "touch" || setActive(null)}
            className="relative h-[168px] rounded-[var(--r-sm)] outline-none focus-visible:shadow-[0_0_0_2px_var(--focus)]"
          >
            {Array.from({ length: lines + 1 }, (_, i) => (
              <i
                key={i}
                aria-hidden
                className="absolute inset-x-0 h-px"
                style={{ top: `${(i / lines) * 100}%`, background: i === above ? "var(--border-strong)" : "var(--chart-grid)" }}
              />
            ))}
            <div aria-hidden className="absolute inset-0 flex">
              {days.map((day, i) => (
                <div
                  key={day.date}
                  data-day={day.date}
                  onPointerEnter={() => setActive(i)}
                  onPointerDown={() => setActive(i)}
                  className={cn("relative min-w-0 flex-1", active === i && "bg-[color-mix(in_srgb,var(--foreground)_6%,transparent)]")}
                >
                  {isZero(day.in) ? null : (
                    <i
                      data-side="in"
                      className="absolute left-1/2 min-h-[2px] w-[64%] max-w-[24px] -translate-x-1/2 rounded-t-[4px]"
                      style={{ bottom: `calc(${100 - zero}% + 1px)`, height: share(day.in), background: IN }}
                    />
                  )}
                  {isZero(day.out) ? null : (
                    <i
                      data-side="out"
                      className="absolute left-1/2 min-h-[2px] w-[64%] max-w-[24px] -translate-x-1/2 rounded-b-[4px]"
                      style={{ top: `calc(${zero}% + 1px)`, height: share(day.out), background: OUT }}
                    />
                  )}
                </div>
              ))}
            </div>
            {shown ? (
              <div
                aria-hidden
                data-testid="flow-tip"
                className="pointer-events-none absolute bottom-full z-10 mb-1 whitespace-nowrap rounded-[var(--r-sm)] border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2 text-[12px] shadow-[var(--shadow-md)]"
                // the same share of its own width moves it back, so it never leaves the chart
                style={{ left: `${middle}%`, transform: `translateX(-${middle}%)` }}
              >
                <div className="mb-1 text-[var(--muted)]">{formatDisplayDate(shown.date, locale)}</div>
                {([["in", IN], ["out", OUT]] as const).map(([side, color]) => (
                  <div key={side} className="flex items-center gap-2">
                    <i className="h-[2px] w-[12px]" style={{ background: color }} />
                    <span className="qty font-semibold">{format(shown[side])}</span>
                    <span className="text-[var(--muted)]">{t(`stockFlow.${side}`)}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
          <div aria-hidden className="mt-1 flex text-[11px] leading-[1.35] text-[var(--faint)]">
            {days.map((day, i) => {
              const [number, month] = formatDisplayDate(day.date, locale).split(" ");
              return (
                <span key={day.date} className={cn("qty min-w-0 flex-1 text-center", active === i && "font-semibold text-[var(--foreground)]")}>
                  {number}
                  {i === 0 || number.replace(/^0/, "") === "1" ? <span className="block whitespace-nowrap">{month}</span> : null}
                </span>
              );
            })}
          </div>
        </div>
      </div>

      <details className="text-[12.5px]">
        <summary className="w-fit cursor-pointer text-[var(--muted)]">{t("stockFlow.asTable")}</summary>
        <table className="mt-2 w-full max-w-[420px]">
          <thead>
            <tr className="border-b border-[var(--border)] text-[12px] text-[var(--muted)]">
              <th scope="col" className="py-1 text-left font-medium">{t("stockFlow.date")}</th>
              <th scope="col" className="py-1 text-right font-medium">{t("stockFlow.in")}</th>
              <th scope="col" className="py-1 text-right font-medium">{t("stockFlow.out")}</th>
            </tr>
          </thead>
          <tbody>
            {days.map((day) => (
              <tr key={day.date} className="border-b border-[var(--border)] last:border-b-0">
                <th scope="row" className="py-1 text-left font-normal">{formatDisplayDate(day.date, locale)}</th>
                <td className="qty py-1 text-right">{format(day.in)}</td>
                <td className="qty py-1 text-right">{format(day.out)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

const lineDays = (data: DailyInOut): FlowDay[] =>
  data.days.map((day) => ({ date: day.date, in: String(day.lines_in), out: String(day.lines_out) }));
const quantityDays = (data: DailyInOut): FlowDay[] =>
  data.days.map((day) => ({ date: day.date, in: day.quantity_in ?? "0", out: day.quantity_out ?? "0" }));

/**
 * The last two weeks of stock in and out. For one product it plots quantities
 * in the product's unit; for all products it counts ledger lines, because
 * pieces and kilograms cannot be added together.
 */
export function StockFlow({ product }: { product?: { id: number; unit: string | null } }) {
  const { t } = useI18n();
  const { data, isLoading, isError, error, refetch } = useDailyInOut(product?.id);
  if (isLoading) return <Skeleton className="h-[230px]" />;
  if (isError || !data) return <ErrorState error={error} onRetry={() => void refetch()} compact />;
  const days = product ? quantityDays(data) : lineDays(data);
  if (days.every((day) => isZero(day.in) && isZero(day.out))) {
    return <EmptyState message={t("stockFlow.empty", { n: DAILY_IN_OUT_DAYS })} />;
  }
  const measure = !product
    ? t("stockFlow.countsLines")
    : product.unit
      ? t("stockFlow.countsUnit", { unit: product.unit })
      : t("stockFlow.countsQuantity");
  return (
    <div className="flex flex-col gap-3">
      <FlowChart days={days} whole={!product} format={product ? formatQty : (value) => formatCount(Number(value))} />
      <p className="text-[11.5px] text-[var(--muted)]">
        {measure} {t("stockFlow.scope")}
      </p>
    </div>
  );
}
