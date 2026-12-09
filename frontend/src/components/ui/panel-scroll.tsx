"use client";

import * as React from "react";

import { cn } from "@/lib/utils";
import { ScrollRegion } from "./scroll-region";

/**
 * The scrolling body of a dashboard panel (`.wc-panel-scroll`). Panels only scroll
 * inside the fit-to-window dashboard; there the body is a {@link ScrollRegion}, so
 * keyboard users can scroll it while its content overflows and nothing inside it can
 * take focus already.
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
