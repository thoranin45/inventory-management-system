"use client";

import * as React from "react";
import { ChevronRight, LayoutGrid } from "lucide-react";

import type { CounterProduct } from "@/lib/api/schemas/counter-sales";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { baht, CARD, PRESS } from "./parts";
import { ProductThumb } from "./product-thumb";

/** Two rows of three. More products make more pages, never a longer page. */
export const QUICK_PAGE = 6;
const GRID = "grid grid-cols-2 gap-2.5 min-[640px]:grid-cols-3";
const SIDE = cn(
  PRESS,
  "flex min-h-11 min-w-0 flex-1 items-center justify-center gap-x-2 gap-y-1 border-[var(--border)] px-2 text-[0.875rem] leading-[1.2] text-[var(--muted)] shadow-[var(--counter-shadow)] hover:text-[var(--accent)] min-[640px]:flex-col",
);

/** Products to sell with one press, for what has no bar code or is sold all day. */
export function QuickProducts({
  products,
  disabled,
  onPick,
  onEdit,
}: {
  /** undefined: on their way */
  products: CounterProduct[] | undefined;
  disabled: boolean;
  onPick: (product: CounterProduct) => void;
  /** only for who may choose them */
  onEdit?: () => void;
}) {
  const t = useT();
  const [at, setAt] = React.useState(0);
  const pages = Array.from({ length: Math.ceil((products?.length ?? 0) / QUICK_PAGE) }, (_, i) => products!.slice(i * QUICK_PAGE, (i + 1) * QUICK_PAGE));
  const page = Math.min(at, Math.max(pages.length - 1, 0));
  if (!products) {
    return (
      <div className={cn(GRID, "flex-none")}>
        {Array.from({ length: QUICK_PAGE }, (_, i) => (
          <div key={i} aria-hidden className={cn(CARD, "wc-skeleton-in h-16")} />
        ))}
      </div>
    );
  }
  return (
    <div className="flex flex-none gap-2.5 max-[639.98px]:flex-col">
      {/* room around it for the shadows; the gap between two pages is wider than that */}
      <div className="-m-2 min-w-0 flex-1 overflow-hidden p-2">
        <div
          role="group"
          aria-label={t("counter.quick")}
          className="flex gap-6 transition-transform duration-300 ease-[var(--ease-out-soft)] motion-reduce:transition-none"
          style={{ transform: `translateX(calc(${-page} * (100% + 1.5rem)))` }}
        >
          {pages.map((shown, i) => (
            <div key={i} inert={i !== page} className={cn(GRID, "w-full flex-none content-start")}>
              {shown.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  disabled={disabled}
                  className={cn(
                    PRESS,
                    "flex h-16 min-w-0 items-center gap-3 border-[var(--border)] px-2.5 text-left shadow-[var(--counter-shadow)] transition-[background-color,border-color,transform] active:scale-[0.98]",
                  )}
                  onClick={() => onPick(p)}
                >
                  <ProductThumb url={p.image_url} className="h-11 w-11" />
                  <span className="line-clamp-2 min-w-0 flex-1 text-[0.9375rem] leading-[1.3]">{p.name}</span>
                  <span className="tnum flex-none text-right leading-[1.25] max-[767.98px]:hidden">
                    <span className="block font-semibold text-[var(--accent)]">{p.price ? baht(p.price) : ""}</span>
                    <span className="block text-[0.875rem] font-normal text-[var(--muted)]">/ {p.unit_name}</span>
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
      {onEdit || pages.length > 1 ? (
        <div className="flex flex-none gap-2.5 min-[640px]:w-[5.25rem] min-[640px]:flex-col">
          {pages.length > 1 ? (
            <button type="button" className={SIDE} aria-label={t("counter.quickNextPage", { page: page + 1, pages: pages.length })} onClick={() => setAt((page + 1) % pages.length)}>
              <ChevronRight aria-hidden className="h-5 w-5" />
              <span className="tnum">
                {page + 1}/{pages.length}
              </span>
            </button>
          ) : null}
          {onEdit ? (
            <button type="button" disabled={disabled} className={SIDE} onClick={onEdit}>
              <LayoutGrid aria-hidden className="h-5 w-5" />
              {t("counter.quickEdit")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
