import * as React from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { LanguageProvider } from "@/lib/i18n/client";
import { Drawer, DrawerContent, DrawerTrigger } from "./drawer";

function Harness() {
  return (
    <LanguageProvider initialLocale="en">
      <Drawer>
        <DrawerTrigger>Open details</DrawerTrigger>
        <DrawerContent title="Invoice INV-0001" aria-describedby={undefined}>
          <p>Lines</p>
        </DrawerContent>
      </Drawer>
    </LanguageProvider>
  );
}

describe("DrawerContent — soft slide-over", () => {
  it("uses the keyframe slide (wc-drawer) and backdrop fade (wc-overlay), not a transition that never runs", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Open details" }));

    const drawer = screen.getByRole("dialog", { name: "Invoice INV-0001" });
    expect(drawer).toHaveAttribute("data-state", "open");
    expect(drawer).toHaveClass("wc-drawer");
    // the old transition classes only moved it on close, after Radix had already removed it
    expect(drawer.className).not.toMatch(/translate-x|transition-transform/);
    expect(document.querySelector(".wc-overlay[data-state='open']")).not.toBeNull();
  });

  it("closes from its close button and is removed (no animation runs in tests)", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Open details" }));
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".wc-overlay")).toBeNull();
  });
});
