"use client";

import * as React from "react";
import { ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";

/** Slides open and shut (globals.css: `.wc-fold`). While shut, what is in it can't be reached. */
export function Fold({ open, id, className, children }: { open: boolean; id?: string; className?: string; children: React.ReactNode }) {
  return (
    <div id={id} className={cn("wc-fold", className)} data-open={open || undefined} inert={!open}>
      {/* relative: hidden labels are absolute, and would else count beyond the edge */}
      <div className="relative min-h-0 overflow-clip [overflow-clip-margin:4px]">
        <div className="wc-fold-items">{children}</div>
      </div>
    </div>
  );
}

/** A part of a form that is seldom needed: one line until it is pressed. */
export function FoldSection({ label, value, forced = false, children }: {
  label: string;
  /** what it holds, shown while it is shut */
  value?: React.ReactNode;
  /** open whatever was pressed, because something in it is wrong */
  forced?: boolean;
  children: React.ReactNode;
}) {
  const id = React.useId();
  const [chosen, setChosen] = React.useState(false);
  const open = chosen || forced;
  return (
    <div className="border-t border-[var(--border)]">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setChosen(!open)}
        className="flex min-h-11 w-full items-center gap-2 rounded-[var(--r-sm)] text-left text-[13px] font-medium focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
      >
        <ChevronDown aria-hidden className={cn("h-4 w-4 flex-none text-[var(--muted)] transition-transform duration-200", !open && "-rotate-90")} />
        <span className="min-w-0 flex-1">{label}</span>{" "}
        {open || !value ? null : <span className="min-w-0 truncate font-normal text-[var(--muted)]">{value}</span>}
      </button>
      <Fold open={open} id={id}>
        <div className="pb-4 pt-1">{children}</div>
      </Fold>
    </div>
  );
}
