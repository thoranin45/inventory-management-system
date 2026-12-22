import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

import { usePrintPdf } from "./print";

const frames = () => [...document.querySelectorAll<HTMLIFrameElement>("iframe.wc-print-frame")];

describe("usePrintPdf", () => {
  let n = 0;
  const revoke = vi.fn();
  beforeEach(() => {
    n = 0;
    revoke.mockReset();
    URL.createObjectURL = vi.fn(() => `blob:pdf-${++n}`);
    URL.revokeObjectURL = revoke;
  });
  afterEach(() => vi.restoreAllMocks());

  it("prints from one hidden frame at a time and cleans up after itself", () => {
    const { result, unmount } = renderHook(() => usePrintPdf());
    result.current(new Blob(["a"]));
    expect(frames()).toHaveLength(1);
    expect(frames()[0]).toHaveAttribute("src", "blob:pdf-1");
    expect(frames()[0]).toHaveAttribute("aria-hidden", "true");

    const print = vi.fn();
    Object.defineProperty(frames()[0], "contentWindow", { value: { focus: vi.fn(), print } });
    frames()[0].onload?.(new Event("load"));
    expect(print).toHaveBeenCalledTimes(1);

    result.current(new Blob(["b"]));
    expect(frames().map((f) => f.getAttribute("src"))).toEqual(["blob:pdf-2"]);
    expect(revoke).toHaveBeenCalledWith("blob:pdf-1");

    unmount();
    expect(frames()).toHaveLength(0);
    expect(revoke).toHaveBeenCalledWith("blob:pdf-2");
  });

  it("opens the PDF in a new tab when the browser can't print a frame", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const { result, unmount } = renderHook(() => usePrintPdf());
    result.current(new Blob(["a"]));
    Object.defineProperty(frames()[0], "contentWindow", {
      value: { focus: vi.fn(), print: () => { throw new Error("no"); } },
    });
    frames()[0].onload?.(new Event("load"));
    expect(open).toHaveBeenCalledWith("blob:pdf-1", "_blank");
    unmount();
  });
});
