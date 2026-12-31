import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";

import { useSoftHeight } from "./use-soft-height";

let notice: () => void;
let height: number;
const animate = vi.fn();

function Box() {
  const inner = React.useRef<HTMLDivElement>(null);
  useSoftHeight(inner);
  return (
    <div data-testid="box">
      <div ref={inner} />
    </div>
  );
}

const becomes = (px: number) => {
  height = px;
  act(() => notice());
};

beforeEach(() => {
  animate.mockReset().mockImplementation(() => ({ onfinish: null, cancel: vi.fn() }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        notice = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
  HTMLElement.prototype.animate = animate as never;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
});

describe("useSoftHeight: a box moves to its new height softly", () => {
  it("starts at the height it has, then goes from the old height to the new one", () => {
    render(<Box />);
    becomes(400);
    expect(animate).not.toHaveBeenCalled();

    becomes(700);
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate.mock.calls[0][0]).toEqual([{ height: "400px" }, { height: "700px" }]);
    expect(screen.getByTestId("box")).toHaveAttribute("data-growing");
  });

  it("takes its own steps for what they are, and goes on from where it stopped", () => {
    render(<Box />);
    becomes(400);
    becomes(700);
    becomes(520); // a step on the way
    expect(animate).toHaveBeenCalledTimes(1);

    act(() => animate.mock.results[0].value.onfinish());
    expect(screen.getByTestId("box")).not.toHaveAttribute("data-growing");
    becomes(760);
    expect(animate.mock.calls[1][0]).toEqual([{ height: "700px" }, { height: "760px" }]);
  });

  it("does not trail behind a window that changes size", () => {
    render(<Box />);
    becomes(700);
    act(() => void window.dispatchEvent(new Event("resize")));
    becomes(500);
    expect(animate).not.toHaveBeenCalled();
  });

  it("stands still for a pixel or two, and for whoever asked for less motion", () => {
    render(<Box />);
    becomes(400);
    becomes(403);
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    becomes(700);
    expect(animate).not.toHaveBeenCalled();
  });
});
