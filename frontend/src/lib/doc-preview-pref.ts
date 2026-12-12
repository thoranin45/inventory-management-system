import * as React from "react";

/**
 * UI pack 3c: whether the document preview beside a drawer is hidden (wide
 * screens show it by default). Kept per browser in localStorage, a convenience
 * and not data; if storage is blocked the choice holds until reload.
 */
const KEY = "akk_doc_preview";
const listeners = new Set<() => void>();
let memory: boolean | null = null;

function read(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "hidden";
  } catch {
    return false;
  }
}

export function setDocPreviewHidden(hidden: boolean): void {
  try {
    if (hidden) window.localStorage.setItem(KEY, "hidden");
    else window.localStorage.removeItem(KEY);
    memory = null;
  } catch {
    memory = hidden;
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useDocPreviewHidden(): boolean {
  return React.useSyncExternalStore(
    subscribe,
    () => memory ?? read(),
    () => false,
  );
}
