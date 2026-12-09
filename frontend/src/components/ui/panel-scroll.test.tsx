import { afterEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { PanelScroll } from "./panel-scroll";

// jsdom has no layout, so the scroll sizes are stubbed per test.
const originals = {
  scrollHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight"),
  clientHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight"),
};
function stubSizes(scrollHeight: number, clientHeight: number) {
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => scrollHeight });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => clientHeight });
}
afterEach(() => {
  for (const [name, descriptor] of Object.entries(originals)) {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
  }
});

describe("PanelScroll", () => {
  it("is a labelled, focusable region while its content overflows (axe scrollable-region-focusable)", () => {
    stubSizes(600, 200);
    render(
      <PanelScroll label="Today" className="p-[18px]">
        <p>rows</p>
      </PanelScroll>,
    );
    const region = screen.getByRole("region", { name: "Today" });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).toHaveClass("wc-panel-scroll", "p-[18px]");
  });

  it("adds no tab stop when nothing overflows", () => {
    stubSizes(200, 200);
    const { container } = render(
      <PanelScroll label="Today">
        <p>rows</p>
      </PanelScroll>,
    );
    expect(screen.queryByRole("region")).toBeNull();
    expect(container.querySelector(".wc-panel-scroll")).not.toHaveAttribute("tabindex");
  });

  it("adds no tab stop when its content can take focus already", () => {
    stubSizes(600, 200);
    const { container } = render(
      <PanelScroll label="Queues">
        <button type="button">Picking</button>
      </PanelScroll>,
    );
    expect(screen.queryByRole("region")).toBeNull();
    expect(container.querySelector(".wc-panel-scroll")).not.toHaveAttribute("tabindex");
  });
});
