"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";

import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";

/**
 * Right-side slide-over ("drawer" in the prototype), built on Radix Dialog
 * for focus-trap, Esc-to-close and scroll-lock. On phones it goes full-width.
 * It slides in from the right and back out, with the backdrop fading
 * (keyframes on data-state in globals.css: `.wc-drawer`, `.wc-overlay`).
 *
 * It takes half the window (Owner 2026-12-23), so a whole document fits without
 * scrolling and its preview gets the other half. `size="small"` is for a form of
 * one or two fields, which would look lost in that much room.
 */
export const Drawer = DialogPrimitive.Root;
export const DrawerTrigger = DialogPrimitive.Trigger;
export const DrawerClose = DialogPrimitive.Close;

export function DrawerContent({
  className,
  children,
  title,
  size = "half",
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & { title: string; size?: "half" | "small" }) {
  const t = useT();
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="wc-overlay fixed inset-0 z-[60] bg-[rgba(10,11,13,0.42)]" />
      <DialogPrimitive.Content
        data-size={size}
        className={cn(
          "wc-drawer fixed inset-y-0 right-0 z-[61] flex flex-col border-l border-[var(--border-strong)] bg-[var(--surface)] shadow-[var(--shadow-lg)] focus:outline-none max-[767.98px]:w-screen max-[767.98px]:border-l-0",
          size === "small" ? "w-[min(var(--drawer-small-w),100vw)]" : "w-[min(var(--drawer-w),100vw)]",
          className,
        )}
        {...props}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] p-4">
          <DialogPrimitive.Title className="text-[15px] font-semibold">{title}</DialogPrimitive.Title>
          <DialogPrimitive.Close
            aria-label={t("common.close")}
            className="grid h-8 w-8 place-items-center rounded-[var(--r-sm)] text-[var(--muted)] hover:bg-[var(--surface-sunken)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
          >
            <X className="h-4 w-4" aria-hidden />
          </DialogPrimitive.Close>
        </div>
        <div className="wc-drawer-body flex flex-1 flex-col gap-4 p-4">{children}</div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
