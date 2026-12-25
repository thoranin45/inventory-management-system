"use client";

import * as React from "react";

/** Longer than a dialog takes to fade out or a drawer to slide away (globals.css: `.wc-dialog`, `.wc-drawer`). */
const LEAVING_MS = 320;

/**
 * For what is only there while its dialog is open, such as a form that starts
 * empty every time: stays until the dialog has gone from the screen, so that it
 * doesn't leave empty. 0 when it isn't there; else which opening this is, to be
 * used as its `key`.
 */
export function useLinger(open: boolean): number {
  const [state, setState] = React.useState({ open, held: open, opening: open ? 1 : 0 });
  if (state.open !== open) setState({ open, held: true, opening: state.opening + (open ? 1 : 0) });
  const leaving = !open && state.held;
  React.useEffect(() => {
    if (!leaving) return;
    const id = window.setTimeout(() => setState((s) => ({ ...s, held: false })), LEAVING_MS);
    return () => window.clearTimeout(id);
  }, [leaving]);
  return open || state.held ? state.opening : 0;
}
