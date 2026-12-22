"use client";

import * as React from "react";

/**
 * Prints a PDF through a hidden frame: the browser prints the PDF itself, at the
 * page size the PDF has. One frame at a time; its blob: URL lives as long as the
 * frame, and both go when the component does.
 */
export function usePrintPdf(): (blob: Blob) => void {
  const current = React.useRef<{ frame: HTMLIFrameElement; url: string } | null>(null);
  const drop = React.useCallback(() => {
    if (!current.current) return;
    current.current.frame.remove();
    URL.revokeObjectURL(current.current.url);
    current.current = null;
  }, []);
  React.useEffect(() => drop, [drop]);
  return React.useCallback(
    (blob: Blob) => {
      drop();
      const url = URL.createObjectURL(blob);
      const frame = document.createElement("iframe");
      frame.className = "wc-print-frame";
      frame.setAttribute("aria-hidden", "true");
      frame.tabIndex = -1;
      frame.onload = () => {
        try {
          frame.contentWindow?.focus();
          frame.contentWindow?.print();
        } catch {
          window.open(url, "_blank");
        }
      };
      frame.src = url;
      document.body.appendChild(frame);
      current.current = { frame, url };
    },
    [drop],
  );
}
