"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * A scroll box that keyboard users can scroll (axe `scrollable-region-focusable`):
 * while its content overflows and nothing inside it can take focus already, it is a
 * labelled, focusable region, so the arrow keys scroll it. Otherwise it is a plain
 * box with no extra tab stop.
 */
export function ScrollRegion({
  label,
  className,
  children,
  ...rest
}: {
  /** Names the region for screen readers, e.g. the panel title or the table caption. */
  label: string;
  className?: string;
  children: React.ReactNode;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "role" | "tabIndex" | "aria-label" | "className" | "children">) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [needsFocus, setNeedsFocus] = React.useState(false);

  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const overflows = el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
      setNeedsFocus(overflows && !el.querySelector(FOCUSABLE));
    };
    update();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    resize?.observe(el);
    const mutation = typeof MutationObserver === "undefined" ? null : new MutationObserver(update);
    mutation?.observe(el, { childList: true, subtree: true });
    window.addEventListener("resize", update);
    return () => {
      resize?.disconnect();
      mutation?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, []);

  return (
    <div
      {...rest}
      ref={ref}
      className={cn(needsFocus && "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)]", className)}
      {...(needsFocus ? { tabIndex: 0, role: "region", "aria-label": label } : {})}
    >
      {children}
    </div>
  );
}
