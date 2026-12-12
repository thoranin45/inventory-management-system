"use client";

import * as React from "react";

import { cn } from "@/lib/utils";
import { ScrollRegion } from "./scroll-region";

/**
 * The body of a dashboard panel (`.wc-panel-scroll`). Since UI pack 3c the
 * dashboard page scrolls as a whole, so panels rarely overflow; the body stays a
 * {@link ScrollRegion}, so keyboard users can still scroll it if its content ever
 * overflows and nothing inside it can take focus already.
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
  return (
    <ScrollRegion label={label} className={cn("wc-panel-scroll", className)}>
      {children}
    </ScrollRegion>
  );
}
