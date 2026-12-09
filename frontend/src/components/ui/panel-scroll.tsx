"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * The scrolling body of a dashboard panel (`.wc-panel-scroll`). Panels only scroll
 * inside the fit-to-window dashboard, so the body becomes a labelled, focusable
 * region (keyboard users can then scroll it with the arrow keys) only while its
 * content overflows and nothing inside it can take focus already.
 */
export function PanelScroll({
  label,
  className,
  children,
}: {
  /** Names the region for screen readers, usually the panel title. */
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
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
      ref={ref}
      className={cn("wc-panel-scroll", needsFocus && "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)]", className)}
      {...(needsFocus ? { tabIndex: 0, role: "region", "aria-label": label } : {})}
    >
      {children}
    </div>
  );
}
