"use client";

import * as React from "react";
import { Barcode } from "lucide-react";

import type { CounterProduct } from "@/lib/api/schemas/counter-sales";
import { useT } from "@/lib/i18n/client";
import { useCounterProducts } from "@/lib/query/counter-sales";
import { useDebounced } from "@/lib/use-debounced";
import { cn } from "@/lib/utils";
import { baht } from "./parts";
import { ProductThumb } from "./product-thumb";

/**
 * A scanner is a keyboard that types a bar code and presses Enter. Enter on
 * something the list has not answered yet is a lookup of its own (`onLookup`):
 * the field is empty again at once, ready for the next scan.
 */
export function ScanField({
  inputRef,
  text,
  notice,
  onText,
  onLookup,
  onPick,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  text: string;
  /** why the last scan added nothing: inside the empty field, so the page below stays where it is */
  notice: string;
  onText: (text: string) => void;
  onLookup: (search: string) => void;
  onPick: (product: CounterProduct, unitId: number | null) => void;
}) {
  const t = useT();
  const id = React.useId();
  const search = text.trim();
  const typed = useDebounced(search, 200);
  const found = useCounterProducts(typed);
  const answer = search !== "" && typed === search ? found.data : undefined;
  const products = answer?.products ?? [];
  const [at, setAt] = React.useState(0);
  const active = Math.min(at, products.length - 1);

  const pick = (product: CounterProduct) => {
    onPick(product, answer?.scanned ? answer.unit_id : null);
    setAt(0);
  };

  return (
    <form
      className="relative"
      onSubmit={(e) => {
        e.preventDefault();
        if (!search) return;
        if (products.length) pick(products[active]);
        else onLookup(search);
      }}
    >
      <Barcode aria-hidden className="pointer-events-none absolute left-5 top-0 h-16 w-7 text-[var(--accent)]" />
      <input
        ref={inputRef}
        autoFocus
        role="combobox"
        aria-label={t("counter.scan")}
        aria-expanded={products.length > 0}
        aria-controls={`${id}-list`}
        aria-activedescendant={products.length ? `${id}-${active}` : undefined}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="done"
        maxLength={100}
        placeholder={notice ? "" : t("counter.scan")}
        value={text}
        onChange={(e) => {
          onText(e.currentTarget.value);
          setAt(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") onText("");
          const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
          if (!step || !products.length) return;
          e.preventDefault();
          setAt((active + step + products.length) % products.length);
        }}
        className="h-16 w-full rounded-[var(--r-lg)] border-2 border-[var(--accent)] bg-[var(--surface)] pl-16 pr-5 text-[1.25rem] shadow-[var(--counter-shadow)] placeholder:text-[var(--faint)] disabled:opacity-60"
      />
      <p role="status" className="pointer-events-none absolute inset-y-0 left-16 right-4 flex items-center">
        {notice ? (
          <span className="wc-view-in line-clamp-2 rounded-[var(--r-md)] bg-[var(--danger-subtle)] px-3 py-1.5 font-medium leading-[1.3] text-[var(--danger)]">{notice}</span>
        ) : null}
      </p>
      {answer ? (
        <div
          data-state="open"
          className="wc-menu absolute inset-x-0 top-[4.375rem] z-20 rounded-[var(--r-lg)] border border-[var(--border-strong)] bg-[var(--surface-raised)] p-1.5 shadow-[var(--shadow-lg)]"
        >
          <ul id={`${id}-list`} role="listbox" aria-label={t("counter.found")} className="flex flex-col">
            {products.map((product, i) => (
              <li
                key={product.id}
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseMove={() => setAt(i)}
                // keeps the cursor in the field
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(product)}
                className={cn(
                  "flex min-h-12 cursor-pointer items-center justify-between gap-4 rounded-[var(--r-md)] px-3.5 py-2 transition-colors duration-150",
                  i === active && "bg-[var(--accent-subtle)]",
                )}
              >
                <span className="flex min-w-0 items-center gap-3">
                  <ProductThumb url={product.image_url} className="h-10 w-10" />
                  {product.name}
                </span>
                <span className="tnum flex-none font-semibold">
                  {product.price ? baht(product.price) : <span className="font-medium text-[var(--warning)]">{t("counter.noPrice")}</span>}
                </span>
              </li>
            ))}
          </ul>
          {products.length ? null : <p className="p-3.5 text-[var(--danger)]">{t("counter.nothingFound")}</p>}
        </div>
      ) : null}
    </form>
  );
}
