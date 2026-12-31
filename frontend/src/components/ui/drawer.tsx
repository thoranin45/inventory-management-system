"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";

import { useSoftHeight } from "@/lib/hooks/use-soft-height";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";

const OpenContext = React.createContext(true);

/** What was in the box stays while the box fades away: callers clear theirs as soon as it closes. */
const Held = React.memo(
  function Held({ children }: { open: boolean; children: React.ReactNode }) {
    return children;
  },
  (_, next) => !next.open,
);

/**
 * A box in the centre with a fixed title and a body that scrolls: for filling in,
 * or a quick look. The whole screen on a phone. Built on Radix Dialog for the
 * focus trap, Esc-to-close and scroll lock; size, place and motion are `.wc-box`
 * in globals.css. A document has a page of its own instead
 * (`components/document-page`), and a question a `Dialog`.
 *
 * It keeps the name it had while it slid in at the right (until 2026-12-30).
 */
export function Drawer({ open, ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return (
    <OpenContext.Provider value={open ?? true}>
      <DialogPrimitive.Root open={open} {...props} />
    </OpenContext.Provider>
  );
}
export const DrawerTrigger = DialogPrimitive.Trigger;
export const DrawerClose = DialogPrimitive.Close;

/** Puts the reader back where they were when the box closes: Radix only knows a `Trigger`, and most boxes have none. */
export function useReturnFocus() {
  const from = React.useRef<Element | null>(null);
  return {
    onOpenAutoFocus: () => {
      from.current = document.activeElement;
    },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      if (from.current instanceof HTMLElement) from.current.focus({ preventScroll: true });
    },
  };
}

function BoxBody({ children }: { children: React.ReactNode }) {
  const ref = React.useRef<HTMLDivElement>(null);
  useSoftHeight(ref);
  return (
    <div ref={ref} className="wc-box-body flex flex-1 flex-col gap-4 p-5">
      {children}
    </div>
  );
}

/** The dimmed page behind a box. */
export const BoxOverlay = () => <DialogPrimitive.Overlay className="wc-overlay fixed inset-0 z-[60] bg-[rgba(10,11,13,0.42)]" />;

export function DrawerContent({
  className,
  children,
  title,
  size = "large",
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  title: string;
  /** large: lines of goods, two columns; medium: a few rows; small: one or two fields */
  size?: "large" | "medium" | "small";
}) {
  const t = useT();
  const open = React.useContext(OpenContext);
  const focus = useReturnFocus();
  return (
    <DialogPrimitive.Portal>
      <BoxOverlay />
      <DialogPrimitive.Content data-size={size} className={cn("wc-box focus:outline-none", className)} {...focus} {...props}>
        <div className="flex flex-none items-center justify-between gap-3 border-b border-[var(--border)] py-3 pl-5 pr-3">
          <DialogPrimitive.Title className="text-[16px] font-semibold">
            <Held open={open}>{title}</Held>
          </DialogPrimitive.Title>
          <DialogPrimitive.Close
            aria-label={t("common.close")}
            className="grid h-8 w-8 flex-none place-items-center rounded-[var(--r-sm)] text-[var(--muted)] hover:bg-[var(--surface-sunken)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
          >
            <X className="h-4 w-4" aria-hidden />
          </DialogPrimitive.Close>
        </div>
        <BoxBody>
          <Held open={open}>{children}</Held>
        </BoxBody>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

/** The buttons of a form in a box: always in sight, at its lower edge. */
export function DrawerFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "sticky -bottom-5 -mx-5 -mb-5 flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--surface)] px-5 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3",
        className,
      )}
      {...props}
    />
  );
}
