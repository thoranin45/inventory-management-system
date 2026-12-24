"use client";

import { ChevronsUpDown, Minus, Plus, X } from "lucide-react";

import { plainNumber } from "@/lib/api/schemas/units";
import { lineAmount, lineGross, lineKey, lineTrouble, unitOf, unitsOf, type Bill, type BillLine, type LineTrouble } from "@/lib/counter-bill";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { cn } from "@/lib/utils";
import { baht, PRESS } from "./parts";
import { ProductThumb } from "./product-thumb";

const TROUBLE: Record<LineTrouble, MessageKey> = {
  gone: "counter.lineGone",
  unit: "counter.lineUnit",
  price: "counter.linePrice",
  count: "counter.lineCount",
  discount: "counter.lineDiscount",
  stock: "counter.lineStock",
};

/** up to six figures and three decimals: a bar code read into the field is no count */
const COUNT_TYPED = /^\d{0,6}(\.\d{0,3})?$/;
/** a button inside a box of its own: the ring is drawn on the inside */
const FLAT =
  "grid h-11 w-11 flex-none place-items-center text-[var(--muted)] transition-colors duration-200 hover:bg-[var(--accent-subtle)] hover:text-[var(--accent)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)] disabled:pointer-events-none disabled:opacity-50";
const HEAD = "sticky top-0 z-10 h-[2.75rem] border-b border-[var(--border)] bg-[var(--surface-sunken)] px-2 text-[0.9375rem] font-medium text-[var(--muted)]";

export interface BillActions {
  count: (key: string, count: string) => void;
  step: (key: string, by: 1 | -1) => void;
  unit: (key: string, unitId: number | null) => void;
  remove: (key: string) => void;
  discount: (key: string) => void;
  /** done with a field: the next scan goes to the scan field again */
  leave: () => void;
}

/**
 * In a narrow box (a tablet, a phone) a row becomes two: the name, and under it
 * the unit with its price, the count and the amount. Nothing scrolls sideways.
 */
function Row({ bill, line, act }: { bill: Bill; line: BillLine; act: BillActions }) {
  const t = useT();
  const key = lineKey(line);
  const { product } = line;
  const units = unitsOf(product);
  const unit = unitOf(line);
  const amount = lineAmount(line);
  const gross = lineGross(line);
  const { discount } = line;
  const trouble = lineTrouble(bill, line);
  const left = [
    t("counter.left", { n: plainNumber(product.available), unit: product.unit_name ?? "" }),
    ...product.units.map((u) => t("counter.holds", { unit: u.unit_name, n: plainNumber(u.factor), base: product.unit_name ?? "" })),
  ].join(" · ");
  const cell = "px-2 py-2.5 align-middle";
  return (
    <tr
      className={cn(
        "wc-view-in transition-colors duration-300 [&>td]:border-b [&>td]:border-[var(--border)]",
        "@max-[44rem]:grid @max-[44rem]:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] @max-[44rem]:items-center @max-[44rem]:border-b @max-[44rem]:border-[var(--border)] @max-[44rem]:px-3 @max-[44rem]:pb-1 @max-[44rem]:[&>td]:border-0 @max-[44rem]:[&>td]:py-1.5",
        bill.last === key && "bg-[var(--accent-subtle)] shadow-[inset_0.1875rem_0_0_var(--accent)]",
      )}
    >
      <td className={cn(cell, "relative h-[4.25rem] pl-[5rem] @max-[44rem]:col-span-2 @max-[44rem]:h-auto @max-[44rem]:min-h-[3.75rem] @max-[44rem]:pl-[4.25rem]")}>
        <ProductThumb url={product.image_url} className="absolute left-4 top-1/2 h-12 w-12 -translate-y-1/2 @max-[44rem]:left-2" />
        <div className="text-[1.0625rem] font-medium leading-[1.35]">{product.name}</div>
        <div className={cn("text-[0.9375rem] leading-[1.35]", !trouble ? "text-[var(--muted)]" : trouble === "stock" ? "text-[var(--warning)]" : "text-[var(--danger)]")}>
          {trouble ? `${t(TROUBLE[trouble])} · ` : ""}
          {trouble === "gone" ? product.sku : left}
        </div>
      </td>
      <td className={cn(cell, "@max-[44rem]:order-1 @max-[44rem]:flex @max-[44rem]:flex-wrap @max-[44rem]:items-center @max-[44rem]:gap-x-1.5")}>
        <span className="tnum hidden whitespace-nowrap @max-[44rem]:inline">{unit?.price ? `${baht(unit.price)} /` : ""}</span>
        {units.length > 1 ? (
          <button
            type="button"
            className={cn(PRESS, "flex h-11 items-center gap-1.5 px-3")}
            aria-label={t("counter.changeUnit", { name: product.name, unit: unit?.unit_name ?? "?" })}
            onClick={() => act.unit(key, units[(units.findIndex((u) => u === unit || u.unit_id === line.unit_id) + 1) % units.length].unit_id)}
          >
            {unit?.unit_name ?? "?"}
            <ChevronsUpDown aria-hidden className="h-4 w-4 text-[var(--muted)]" />
          </button>
        ) : (
          (unit?.unit_name ?? "")
        )}
      </td>
      <td className={cn(cell, "tnum text-right @max-[44rem]:hidden")}>{unit?.price ? baht(unit.price) : "–"}</td>
      <td className={cn(cell, "@max-[44rem]:order-2")}>
        <div className="mx-auto flex w-fit items-center overflow-hidden rounded-[var(--r-lg)] border border-[var(--border-strong)] bg-[var(--surface)]">
          <button type="button" className={FLAT} aria-label={t("counter.fewer", { name: product.name })} onClick={() => act.step(key, -1)}>
            <Minus aria-hidden className="h-5 w-5" />
          </button>
          <input
            inputMode="decimal"
            autoComplete="off"
            aria-label={t("counter.countOf", { name: product.name })}
            aria-invalid={trouble === "count"}
            value={line.count}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              const count = e.currentTarget.value.replaceAll(",", "");
              if (COUNT_TYPED.test(count)) act.count(key, count);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              act.leave();
            }}
            className="tnum h-11 w-[4.5rem] border-x @max-[44rem]:w-12 border-[var(--border)] bg-transparent text-center text-[1.1875rem] font-semibold transition-colors duration-200 aria-invalid:bg-[var(--danger-subtle)]"
          />
          <button type="button" className={FLAT} aria-label={t("counter.more", { name: product.name })} onClick={() => act.step(key, 1)}>
            <Plus aria-hidden className="h-5 w-5" />
          </button>
        </div>
      </td>
      <td className={cn(cell, "tnum py-1 text-right @max-[44rem]:order-3")}>
        {/* the amount is the button for a discount: nothing more in the row, and nothing moves when there is one */}
        <button
          type="button"
          disabled={!gross}
          className="-mr-2 ml-auto flex min-h-[3.25rem] flex-col items-end justify-center rounded-[var(--r-md)] px-2 leading-[1.25] transition-colors duration-200 hover:bg-[var(--accent-subtle)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)] disabled:pointer-events-none"
          aria-label={t(discount ? "counter.discountOf" : "counter.discountNone", { name: product.name })}
          onClick={() => act.discount(key)}
        >
          <span className="text-[1.1875rem] font-semibold">{amount ? baht(amount) : "–"}</span>
          <span className={cn("whitespace-nowrap text-[0.875rem]", discount ? "font-medium text-[var(--accent)]" : "text-[var(--muted)]")}>
            {discount
              ? t("counter.discountOff", { amount: discount.kind === "PERCENT" ? `${Number(discount.value)}%` : baht(discount.value) })
              : t("counter.discount")}
          </span>
        </button>
      </td>
      <td className={cn(cell, "pr-4 @max-[44rem]:justify-self-end @max-[44rem]:pr-0")}>
        <button
          type="button"
          className={cn(FLAT, "rounded-[var(--r-md)] hover:bg-[var(--danger-subtle)] hover:text-[var(--danger)]")}
          aria-label={t("counter.remove", { name: product.name })}
          onClick={() => act.remove(key)}
        >
          <X aria-hidden className="h-[1.125rem] w-[1.125rem]" />
        </button>
      </td>
    </tr>
  );
}

export function BillTable({ bill, act }: { bill: Bill; act: BillActions }) {
  const t = useT();
  return (
    <table className="w-full border-separate border-spacing-0 @max-[44rem]:block">
      <thead className="@max-[44rem]:sr-only">
        <tr>
          <th scope="col" className={cn(HEAD, "w-[40%] pl-5 text-left")}>
            {t("counter.colProduct")}
          </th>
          <th scope="col" className={cn(HEAD, "w-[12%] text-left")}>
            {t("counter.colUnit")}
          </th>
          <th scope="col" className={cn(HEAD, "w-[11%] text-right")}>
            {t("counter.colPrice")}
          </th>
          <th scope="col" className={cn(HEAD, "w-[18%] text-center")}>
            {t("counter.colCount")}
          </th>
          <th scope="col" className={cn(HEAD, "w-[13%] text-right")}>
            {t("counter.colAmount")}
          </th>
          <th scope="col" className={cn(HEAD, "w-[6%] pr-4")}>
            <span className="sr-only">{t("counter.colRemove")}</span>
          </th>
        </tr>
      </thead>
      <tbody className="@max-[44rem]:block">
        {bill.lines.map((line) => (
          <Row key={lineKey(line)} bill={bill} line={line} act={act} />
        ))}
      </tbody>
    </table>
  );
}
