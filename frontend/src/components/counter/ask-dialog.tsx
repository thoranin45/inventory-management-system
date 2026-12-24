"use client";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { DIALOG, PRESS } from "./parts";

/** One question before something is left or thrown away. The safe answer has the cursor, so a stray Enter or Esc loses nothing. */
export function AskDialog({
  open,
  title,
  body,
  stay,
  go,
  onStay,
  onGo,
}: {
  open: boolean;
  title: string;
  body: string;
  stay: string;
  go: string;
  onStay: () => void;
  onGo: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? undefined : onStay())}>
      <DialogContent title={title} className={cn(DIALOG, "w-[min(34rem,94vw)] gap-5")}>
        <div>{body}</div>
        <div className="grid grid-cols-2 gap-3 max-[479.98px]:grid-cols-1">
          <button type="button" className={cn(PRESS, "min-h-[3rem] px-4 text-[1rem] text-[var(--danger)]")} onClick={onGo}>
            {go}
          </button>
          <button
            type="button"
            autoFocus
            className="min-h-[3rem] rounded-[var(--r-md)] bg-[var(--primary)] px-4 text-[1rem] font-semibold text-[var(--primary-fg)] transition-[filter] duration-200 hover:brightness-[1.07] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
            onClick={onStay}
          >
            {stay}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
