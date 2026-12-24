"use client";

import * as React from "react";
import { Coins } from "lucide-react";

import { typedMoney } from "@/lib/counter-bill";
import { useT } from "@/lib/i18n/client";
import { useOpenShift } from "@/lib/query/counter-sales";
import { cn } from "@/lib/utils";
import { CashCount } from "./cash-count";
import { ALERT, CARD, MAIN_PRESS, refusal } from "./parts";

/** Nothing is sold before the change in the drawer is counted. The bill on the counter waits behind this. */
export function ShiftGate() {
  const t = useT();
  const open = useOpenShift();
  const [cash, setCash] = React.useState("");
  const amount = typedMoney(cash);
  return (
    <main className="wc-view-in flex min-h-0 flex-1 justify-center overflow-y-auto p-4 [align-items:safe_center]">
      <form
        className={cn(CARD, "flex w-[min(100%,42rem)] flex-none flex-col gap-5 p-7 max-[767.98px]:p-5")}
        onSubmit={(e) => {
          e.preventDefault();
          if (amount !== null && !open.isPending) open.mutate(amount);
        }}
      >
        <div className="flex items-center gap-4">
          <span aria-hidden className="grid h-14 w-14 flex-none place-items-center rounded-[var(--r-full)] bg-[var(--accent-subtle)] text-[var(--accent)]">
            <Coins strokeWidth={1.5} className="h-8 w-8" />
          </span>
          <div>
            <h2 className="text-[1.375rem] font-semibold">{t("counter.gateTitle")}</h2>
            <p className="text-[var(--muted)]">{t("counter.gateBody")}</p>
          </div>
        </div>
        <CashCount label={t("counter.gateCash")} value={cash} onValue={setCash} />
        {open.isError ? (
          <p role="alert" className={ALERT}>
            {refusal(t, open.error).join(" ")}
          </p>
        ) : null}
        <button type="submit" className={MAIN_PRESS} disabled={amount === null || open.isPending}>
          {t(open.isPending ? "counter.selling" : "counter.gateOpen")}
        </button>
      </form>
    </main>
  );
}
