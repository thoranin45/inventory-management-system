import { afterEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { ScrollRegion } from "./scroll-region";

// jsdom has no layout, so the scroll sizes are stubbed per test.
const names = ["scrollWidth", "clientWidth", "scrollHeight", "clientHeight"] as const;
const originals = Object.fromEntries(names.map((n) => [n, Object.getOwnPropertyDescriptor(HTMLElement.prototype, n)]));
function stubWidths(scrollWidth: number, clientWidth: number) {
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", { configurable: true, get: () => scrollWidth });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => clientWidth });
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => 100 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 100 });
}
afterEach(() => {
  for (const [name, descriptor] of Object.entries(originals)) {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
  }
});

describe("ScrollRegion", () => {
  it("takes keyboard focus while a wide table scrolls sideways, and keeps the caller's attributes", () => {
    stubWidths(820, 716);
    render(
      <ScrollRegion label="Gross profit from 01/01/2026 to 09/12/2026" className="overflow-x-auto" aria-busy>
        <table>
          <tbody>
            <tr>
              <td>12,000.00</td>
            </tr>
          </tbody>
        </table>
      </ScrollRegion>,
    );
    const region = screen.getByRole("region", { name: "Gross profit from 01/01/2026 to 09/12/2026" });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).toHaveAttribute("aria-busy", "true");
    expect(region).toHaveClass("overflow-x-auto");
    expect(region).not.toHaveClass("wc-panel-scroll");
  });

  it("stays a plain box while everything fits", () => {
    stubWidths(716, 716);
    const { container } = render(
      <ScrollRegion label="Documents" className="overflow-x-auto">
        <p>table</p>
      </ScrollRegion>,
    );
    expect(screen.queryByRole("region")).toBeNull();
    expect(container.firstElementChild).not.toHaveAttribute("tabindex");
  });
});
