import * as React from "react";
import { Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";

/**
 * One line of goods in a form: which goods at the left, how many and for how much
 * at the right, so a long order stays short. One under the other on a narrow screen.
 */
export function GoodsLine({ title, removeLabel, onRemove, goods, children }: {
  title: string;
  removeLabel: string;
  /** null for the only line there is */
  onRemove: (() => void) | null;
  goods: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-3">
      <div className="mb-1 flex min-h-8 items-center justify-between">
        <span className="text-[12px] font-semibold text-[var(--muted)]">{title}</span>
        {onRemove ? (
          <Button size="icon" variant="ghost" aria-label={removeLabel} onClick={onRemove}>
            <Trash2 aria-hidden className="h-4 w-4" />
          </Button>
        ) : null}
      </div>
      <div className="grid gap-x-5 gap-y-3 @min-[760px]:grid-cols-[minmax(0,6fr)_minmax(0,5fr)]">
        <div className="flex min-w-0 flex-col gap-3">{goods}</div>
        <div className="flex min-w-0 flex-col gap-2">{children}</div>
      </div>
    </div>
  );
}
