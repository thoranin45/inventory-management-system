"use client";

import * as React from "react";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { SearchInput } from "@/components/ui/search-input";
import { ErrorState } from "@/components/ui/states";
import type { CounterCustomer } from "@/lib/api/schemas/counter-sales";
import { useT } from "@/lib/i18n/client";
import { useCounterCustomers } from "@/lib/query/counter-sales";

const CHOICE =
  "flex min-h-11 w-full items-center justify-between gap-3 rounded-[var(--r-sm)] px-3 py-2 text-left text-[14px] transition-colors duration-150 hover:bg-[var(--accent-subtle)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]";

function Choices({ walkIn, onChoose }: { walkIn: string; onChoose: (customer: CounterCustomer | null) => void }) {
  const t = useT();
  const [search, setSearch] = React.useState("");
  const wanted = search.trim();
  const found = useCounterCustomers(wanted);
  return (
    <div className="flex flex-col gap-3">
      <SearchInput value={search} onCommit={setSearch} placeholder={t("counter.customerSearch")} ariaLabel={t("counter.customerSearch")} className="flex-none" />
      <div className="flex min-h-[220px] flex-col">
        {wanted.length < 2 ? (
          <button type="button" className={CHOICE} onClick={() => onChoose(null)}>
            {walkIn}
          </button>
        ) : found.isError ? (
          <ErrorState error={found.error} onRetry={() => void found.refetch()} />
        ) : found.data?.length === 0 ? (
          <p className="px-3 py-2 text-[13px] text-[var(--muted)]">{t("counter.customerNone")}</p>
        ) : (
          found.data?.map((c) => (
            <button key={c.id} type="button" className={CHOICE} onClick={() => onChoose(c)}>
              <span>{c.name}</span>
              <span className="tnum flex-none text-[13px] text-[var(--muted)]">{c.phone}</span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}

export function CustomerDialog({
  open,
  walkIn,
  onOpenChange,
  onChoose,
}: {
  open: boolean;
  walkIn: string;
  onOpenChange: (open: boolean) => void;
  onChoose: (customer: CounterCustomer | null) => void;
}) {
  const t = useT();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t("counter.chooseCustomer")} description={t("counter.customerLede")} className="w-[min(520px,94vw)]">
        <Choices walkIn={walkIn} onChoose={onChoose} />
      </DialogContent>
    </Dialog>
  );
}
