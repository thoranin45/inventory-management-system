"use client";

import * as React from "react";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { allowanceOf, discountOf, goodsTotal, lineGross, lineKey, typedMoney, type Bill, type Discount } from "@/lib/counter-bill";
import { compareDecimals, isZero, subtractDecimals } from "@/lib/decimal";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { MoneyField, Toggle } from "./fields";
import { ALERT, baht, DIALOG, GO_PRESS, PRESS } from "./parts";

const QUICK = ["5", "10", "15", "20"];

function Form({ bill, line, percent, onUse }: { bill: Bill; line: string | null; percent: string | null; onUse: (discount: Discount | undefined) => void }) {
  const t = useT();
  const row = bill.lines.find((l) => lineKey(l) === line);
  const start = row ? row.discount : bill.discount;
  const [kind, setKind] = React.useState<Discount["kind"]>(start?.kind ?? "BAHT");
  const [value, setValue] = React.useState(start?.value ?? "");
  const before = (row ? lineGross(row) : goodsTotal(bill)) ?? "0.00";
  const typed = typedMoney(value);
  const some = typed !== null && !isZero(typed);
  const taken = some ? discountOf({ kind, value: typed }, before) : "0.00";
  const after = subtractDecimals(before, taken, 2);
  // a line may be free, a bill may not: there is no receipt for nothing
  const left = compareDecimals(after, "0");
  const problem = left < 0 ? t("counter.discountTooMuch") : left === 0 && !row ? t("counter.discountWhole") : "";
  const ready = some && !problem && !isZero(taken);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && typed !== null) onUse({ kind, value: typed });
      }}
    >
      <Toggle
        label={t("counter.discountKind")}
        value={kind}
        options={[{ key: "BAHT", label: t("counter.discountBaht") }, { key: "PERCENT", label: t("counter.discountPercent") }]}
        onChange={setKind}
      />
      <MoneyField label={t(kind === "BAHT" ? "counter.discountBaht" : "counter.discountPercent")} value={value} onValue={setValue} autoFocus />
      <div className="grid grid-cols-4 gap-2">
        {QUICK.map((q) => (
          <button key={q} type="button" className={cn(PRESS, "tnum h-11 font-semibold")} onClick={() => { setKind("PERCENT"); setValue(q); }}>
            {q}%
          </button>
        ))}
      </div>
      <dl className="tnum rounded-[var(--r-lg)] bg-[var(--surface-sunken)] px-4 py-3">
        <div className="flex justify-between gap-4 text-[var(--muted)]">
          <dt>{t("counter.discountBefore")}</dt>
          <dd>{baht(before)}</dd>
        </div>
        <div className="flex justify-between gap-4 text-[var(--muted)]">
          <dt>{t("counter.discountTaken")}</dt>
          <dd>−{baht(taken)}</dd>
        </div>
        <div className="mt-1 flex items-baseline justify-between gap-4 text-[1.25rem] font-semibold">
          <dt>{t("counter.discountAfter")}</dt>
          <dd data-testid="discount-after">{left < 0 ? "–" : baht(after)}</dd>
        </div>
      </dl>
      {problem ? (
        <p role="alert" className={ALERT}>
          {problem}
        </p>
      ) : percent !== null ? (
        <p className="text-[0.9375rem] text-[var(--muted)]">
          {isZero(percent) ? t("counter.discountAskAll") : t("counter.discountLimit", { percent: Number(percent), amount: baht(allowanceOf(bill, percent)) })}
        </p>
      ) : null}
      <div className="flex justify-end gap-3">
        {start ? (
          <button type="button" className={cn(PRESS, "mr-auto min-h-[3rem] px-4 text-[var(--danger)]")} onClick={() => onUse(undefined)}>
            {t("counter.discountRemove")}
          </button>
        ) : null}
        <button type="submit" className={cn(GO_PRESS, "min-h-[3rem]")} disabled={!ready}>
          {t("counter.discountUse")}
        </button>
      </div>
    </form>
  );
}

/** Baht or percent, off one line or (no line) off the whole bill. */
export function DiscountDialog({
  open,
  bill,
  line,
  percent,
  onUse,
  onOpenChange,
}: {
  open: boolean;
  bill: Bill;
  line: string | null;
  /** what a cashier takes off without asking; null for an admin */
  percent: string | null;
  onUse: (discount: Discount | undefined) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const name = bill.lines.find((l) => lineKey(l) === line)?.product.name;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={name ? t("counter.discountOf", { name }) : t("counter.discountBill")} className={cn(DIALOG, "w-[min(30rem,94vw)] gap-4")}>
        <Form bill={bill} line={line} percent={percent} onUse={onUse} />
      </DialogContent>
    </Dialog>
  );
}
