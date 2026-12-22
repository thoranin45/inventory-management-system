import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { WorkConsoleLayout } from "./work-console-layout";

const layout = (kbActive: boolean) => (
  <WorkConsoleLayout
    header={null}
    lines={null}
    kbActive={kbActive}
    side={
      <>
        <input aria-label="Scan" />
        <button type="button">Finish</button>
      </>
    }
  />
);

describe("WorkConsoleLayout dock", () => {
  // The dock moves when the scan field loses focus: a tap that takes the focus is dropped by the browser.
  it("keeps the focus in the scan field while a dock button is tapped", () => {
    const { rerender } = render(layout(true));
    expect(fireEvent.mouseDown(screen.getByRole("button", { name: "Finish" }))).toBe(false); // default prevented
    expect(fireEvent.mouseDown(screen.getByRole("textbox", { name: "Scan" }))).toBe(true);
    rerender(layout(false));
    expect(fireEvent.mouseDown(screen.getByRole("button", { name: "Finish" }))).toBe(true);
  });
});
