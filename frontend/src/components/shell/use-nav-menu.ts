"use client";

import * as React from "react";

import { menuOf } from "@/lib/nav";

export type NavMenu = "main" | "settings";

/**
 * Which of the two menus a column shows: the one the page belongs to, until the
 * person switches it by hand. Only an admin has a settings menu.
 *
 * Switching takes away the control that was pressed, so the focus goes to the
 * one with `entryRef`: the way back in the settings menu, the way in to it in
 * the main one.
 */
export function useNavMenu(pathname: string, admin: boolean) {
  const own: NavMenu = admin ? menuOf(pathname) : "main";
  const [menu, setMenu] = React.useState(own);
  // the first menu is simply there; one that takes the other's place slides in
  const [moved, setMoved] = React.useState(false);
  const [seenPath, setSeenPath] = React.useState(pathname);
  if (pathname !== seenPath) {
    setSeenPath(pathname);
    if (menu !== own) {
      setMenu(own);
      setMoved(true);
    }
  }

  const byHand = React.useRef(false);
  const entryRef = React.useCallback((el: HTMLElement | null) => {
    if (el && byHand.current) el.focus();
    if (el) byHand.current = false;
  }, []);
  const show = (next: NavMenu) => {
    if (next === menu) return;
    byHand.current = true;
    setMenu(next);
    setMoved(true);
  };

  return { menu, moved, show, entryRef };
}

/** A click that opens the page in another tab or window leaves this one as it is. */
export const opensElsewhere = (e: React.MouseEvent) => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
