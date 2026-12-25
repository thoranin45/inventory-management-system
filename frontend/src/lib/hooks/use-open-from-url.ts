"use client";

import * as React from "react";

/** Opens the document named by `?open=<id>` once: a link to one that has no page of its own yet. */
export function useOpenFromUrl(param: string | null, openFn: (id: number) => void) {
  const done = React.useRef(false);
  React.useEffect(() => {
    if (done.current || !param) return;
    const id = Number(param);
    if (Number.isInteger(id) && id > 0) {
      done.current = true;
      openFn(id);
    }
  }, [param, openFn]);
}
