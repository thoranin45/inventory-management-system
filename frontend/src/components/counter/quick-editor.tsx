"use client";

import * as React from "react";
import { ArrowDown, ArrowUp, Check, Plus, X } from "lucide-react";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { SearchInput } from "@/components/ui/search-input";
import { ErrorState } from "@/components/ui/states";
import { isApiError } from "@/lib/api/errors";
import { MAX_QUICK, type CounterProduct } from "@/lib/api/schemas/counter-sales";
import { useT } from "@/lib/i18n/client";
import { useChooseQuick, useCounterProducts } from "@/lib/query/counter-sales";
import { cn } from "@/lib/utils";
import { baht, DIALOG, PRESS, TALL_DIALOG } from "./parts";
import { ProductThumb } from "./product-thumb";

const SMALL =
  "grid h-10 w-10 flex-none place-items-center rounded-[var(--r-md)] text-[var(--muted)] transition-colors duration-200 hover:bg-[var(--accent-subtle)] hover:text-[var(--accent)] focus-visible:outline-2 focus-visible:outline-[var(--focus)] disabled:pointer-events-none disabled:opacity-35";
const HEAD = "flex-none text-[1rem] font-semibold";

function Goods({ product }: { product: CounterProduct }) {
  const t = useT();
  return (
    <>
      <ProductThumb url={product.image_url} className="h-10 w-10" />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-[0.9375rem] leading-[1.3]">{product.name}</span>
        <span className={cn("tnum block text-[0.875rem] leading-[1.3]", product.price ? "text-[var(--muted)]" : "text-[var(--warning)]")}>
          {product.price ? `${baht(product.price)} / ${product.unit_name ?? ""}` : t("counter.noPrice")}
        </span>
      </span>
    </>
  );
}

function Editor({ start, chosen, onDone }: { start: CounterProduct[]; chosen: boolean; onDone: () => void }) {
  const t = useT();
  const save = useChooseQuick();
  const [list, setList] = React.useState(start);
  const [search, setSearch] = React.useState("");
  const wanted = search.trim();
  const found = useCounterProducts(wanted);
  const full = list.length >= MAX_QUICK;
  const send = (products: CounterProduct[]) => save.mutate(products.map((p) => p.id), { onSuccess: onDone });
  const move = (from: number, by: 1 | -1) =>
    setList((now) => {
      const next = [...now];
      [next[from], next[from + by]] = [next[from + by], next[from]];
      return next;
    });
  return (
    <>
      <div className="grid min-h-0 flex-1 grid-cols-2 gap-6 max-[767.98px]:block max-[767.98px]:space-y-6 max-[767.98px]:overflow-y-auto">
        <section aria-label={t("counter.quickShown")} className="flex min-h-0 flex-col gap-2.5">
          <h3 className={HEAD}>
            {t("counter.quickShown")} <span className="tnum font-normal text-[var(--muted)]">{list.length}/{MAX_QUICK}</span>
          </h3>
          {list.length ? (
            <ol className="wc-counter-list flex min-h-0 flex-col overflow-y-auto pr-1 max-[767.98px]:overflow-visible max-[767.98px]:pr-0">
              {list.map((p, i) => (
                <li key={p.id} className="wc-view-in flex min-h-[3.75rem] items-center gap-2.5 border-b border-[var(--border)] py-1.5">
                  <span aria-hidden className="tnum w-6 flex-none text-right text-[0.9375rem] text-[var(--muted)]">
                    {i + 1}
                  </span>
                  <Goods product={p} />
                  <span className="flex flex-none">
                    <button type="button" className={SMALL} disabled={i === 0} aria-label={t("counter.quickUp", { name: p.name })} onClick={() => move(i, -1)}>
                      <ArrowUp aria-hidden className="h-[1.125rem] w-[1.125rem]" />
                    </button>
                    <button type="button" className={SMALL} disabled={i === list.length - 1} aria-label={t("counter.quickDown", { name: p.name })} onClick={() => move(i, 1)}>
                      <ArrowDown aria-hidden className="h-[1.125rem] w-[1.125rem]" />
                    </button>
                    <button
                      type="button"
                      className={cn(SMALL, "hover:bg-[var(--danger-subtle)] hover:text-[var(--danger)]")}
                      aria-label={t("counter.quickRemove", { name: p.name })}
                      onClick={() => setList((now) => now.filter((q) => q.id !== p.id))}
                    >
                      <X aria-hidden className="h-[1.125rem] w-[1.125rem]" />
                    </button>
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="rounded-[var(--r-md)] bg-[var(--surface-sunken)] px-4 py-6 text-center text-[var(--muted)]">{t("counter.quickNone")}</p>
          )}
        </section>

        <section aria-label={t("counter.quickAdd")} className="flex min-h-0 flex-col gap-2.5">
          <h3 className={HEAD}>{t("counter.quickAdd")}</h3>
          <SearchInput value={search} onCommit={setSearch} placeholder={t("counter.quickSearch")} ariaLabel={t("counter.quickSearch")} className="flex-none [&>input]:h-11 [&>input]:pl-10 [&>input]:text-[1rem]! [&>svg]:left-3 [&>svg]:h-4 [&>svg]:w-4" />
          <div className="wc-counter-list min-h-0 flex-1 overflow-y-auto pr-1 max-[767.98px]:overflow-visible max-[767.98px]:pr-0">
            {full ? (
              <p className="py-2 text-[var(--warning)]">{t("counter.quickFull", { n: MAX_QUICK })}</p>
            ) : !wanted ? (
              <p className="py-2 text-[var(--muted)]">{t("counter.quickSearchHint")}</p>
            ) : found.isError ? (
              <ErrorState error={found.error} onRetry={() => void found.refetch()} />
            ) : found.data?.products.length === 0 ? (
              <p className="py-2 text-[var(--muted)]">{t("counter.nothingFound")}</p>
            ) : (
              <ul className="flex flex-col">
                {found.data?.products.map((p) => {
                  const there = list.some((q) => q.id === p.id);
                  return (
                    <li key={p.id}>
                      <button
                        type="button"
                        disabled={there}
                        className="flex min-h-[3.75rem] w-full items-center gap-2.5 rounded-[var(--r-md)] border-b border-[var(--border)] px-1.5 py-1.5 text-left transition-colors duration-150 hover:bg-[var(--accent-subtle)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)] disabled:pointer-events-none"
                        onClick={() => setList((now) => [...now, p])}
                      >
                        <Goods product={p} />
                        <span className={cn("flex flex-none items-center gap-1.5 text-[0.9375rem] font-medium", there ? "text-[var(--success)]" : "text-[var(--accent)]")}>
                          {there ? <Check aria-hidden className="h-[1.125rem] w-[1.125rem]" /> : <Plus aria-hidden className="h-[1.125rem] w-[1.125rem]" />}
                          {there ? t("counter.quickThere") : t("counter.quickPut")}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      </div>
      {save.isError ? (
        <p role="alert" className="flex-none rounded-[var(--r-md)] bg-[var(--danger-subtle)] px-4 py-2.5 text-[var(--danger)]">
          {isApiError(save.error) && save.error.status === 404 ? t("counter.quickGone") : ((isApiError(save.error) && save.error.userMessage) || t("common.somethingWrong"))}
        </p>
      ) : null}
      <div className="flex flex-none flex-wrap items-center justify-end gap-3">
        {chosen ? (
          <button type="button" disabled={save.isPending} className={cn(PRESS, "mr-auto min-h-11 border-transparent bg-transparent px-3 text-[var(--accent)]")} onClick={() => send([])}>
            {t("counter.quickAuto")}
          </button>
        ) : null}
        <button type="button" disabled={save.isPending} className={cn(PRESS, "min-h-11 px-5")} onClick={onDone}>
          {t("counter.quickCancel")}
        </button>
        <button
          type="button"
          disabled={save.isPending || !list.length}
          className="min-h-11 rounded-[var(--r-md)] bg-[var(--primary)] px-6 font-semibold text-[var(--primary-fg)] transition-[filter,opacity] duration-200 hover:brightness-[1.07] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:pointer-events-none disabled:opacity-50"
          onClick={() => send(list)}
        >
          {save.isPending ? t("counter.selling") : t("counter.quickSave")}
        </button>
      </div>
    </>
  );
}

/** Which products have a button on the counter page, and in what order. For every till at once. */
export function QuickEditor({
  open,
  products,
  chosen,
  onOpenChange,
}: {
  open: boolean;
  products: CounterProduct[];
  chosen: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t("counter.quickEdit")}
        description={t(chosen ? "counter.quickLede" : "counter.quickLedeAuto")}
        className={cn(DIALOG, TALL_DIALOG, "w-[min(64rem,94vw)]")}
      >
        <Editor start={products} chosen={chosen} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
