"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

/** marks the second history entry of the page in `history.state` */
const HELD = "akk_held";
const isHeld = () => Boolean((window.history.state as Record<string, unknown> | null)?.[HELD]);

/**
 * Asks before a page with something unfinished on it is left: by the browser's Back
 * (its button, a mouse's side button, a swipe), by a link, or by closing or loading the tab.
 *
 * - "ask": Back and links wait for `leave()` or `stay()`.
 * - "hold": they do nothing at all, for the moments when leaving makes no sense.
 * - `null`: nothing is held.
 *
 * Back can't be refused, so the page has a second history entry of its own on top: Back
 * only takes that one away, and it is put back. The browser asks in its own words when
 * the tab is closed or loaded again, also while `closing` alone is true.
 * A browser may let a second Back through that comes before any click on the page.
 * So this is a warning, not a lock: what must not get lost has to be stored as well.
 */
export function useLeaveGuard(guard: "ask" | "hold" | null, closing = guard !== null) {
  const router = useRouter();
  const [exit, setExit] = React.useState<{ go: () => void } | null>(null);
  const leaving = React.useRef(false);
  const on = guard !== null;

  React.useEffect(() => {
    // with the router's own entries in it, or the router would load the whole page again on Back
    if (on && !isHeld()) window.history.pushState({ ...window.history.state, [HELD]: true }, "");
  }, [on]);

  const onBack = React.useEffectEvent(() => {
    if (leaving.current || isHeld()) return;
    if (!guard) {
      window.history.back(); // the entry on top was all there was to leave: go where Back was meant to go
      return;
    }
    window.history.pushState({ ...window.history.state, [HELD]: true }, "");
    // it is the last entry now. With only the page's own two there is nowhere to go back to
    const go = () => (window.history.length > 2 ? window.history.go(-2) : router.push("/"));
    if (guard === "ask") setExit({ go });
  });
  const onLink = React.useEffectEvent((e: MouseEvent) => {
    if (!guard || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (!link || link.target || link.origin !== window.location.origin || link.pathname === window.location.pathname) return;
    e.preventDefault();
    e.stopPropagation();
    const to = link.pathname + link.search;
    if (guard === "ask") setExit({ go: () => router.push(to) });
  });
  const onClose = React.useEffectEvent((e: BeforeUnloadEvent) => {
    if (closing && !leaving.current) e.preventDefault();
  });

  React.useEffect(() => {
    const here = window.location.pathname;
    /** whether the entry shown is the one on top: only then is Back ours */
    let held = isHeld();
    const back = () => {
      // another page: several steps back at once, nothing can be held any more
      if (held && window.location.pathname === here) onBack();
      held = isHeld();
    };
    const link = (e: MouseEvent) => onLink(e);
    // shown again as it was left, after all
    const shown = () => {
      leaving.current = false;
    };
    window.addEventListener("popstate", back);
    window.addEventListener("pageshow", shown);
    document.addEventListener("click", link, true);
    return () => {
      window.removeEventListener("popstate", back);
      window.removeEventListener("pageshow", shown);
      document.removeEventListener("click", link, true);
    };
  }, [on]);
  React.useEffect(() => {
    // listened to only when needed: a page that listens is not kept ready for Forward by some browsers
    if (!closing) return;
    const close = (e: BeforeUnloadEvent) => onClose(e);
    window.addEventListener("beforeunload", close);
    return () => window.removeEventListener("beforeunload", close);
  }, [closing]);

  return {
    asking: exit !== null && guard === "ask",
    stay: () => setExit(null),
    leave: () => {
      leaving.current = true;
      setExit(null);
      exit?.go();
    },
  };
}
