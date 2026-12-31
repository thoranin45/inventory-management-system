import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { LanguageProvider } from "@/lib/i18n/client";
import { Drawer, DrawerContent, DrawerTrigger } from "./drawer";

function Harness() {
  return (
    <LanguageProvider initialLocale="en">
      <Drawer>
        <DrawerTrigger>Open details</DrawerTrigger>
        <DrawerContent title="Product A" aria-describedby={undefined}>
          <p>Lots</p>
        </DrawerContent>
      </Drawer>
    </LanguageProvider>
  );
}

describe("DrawerContent: a box in the centre", () => {
  it("fades in over a dimmed page (keyframes on data-state, not a transition that never runs)", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Open details" }));

    const box = screen.getByRole("dialog", { name: "Product A" });
    expect(box).toHaveAttribute("data-state", "open");
    expect(box).toHaveClass("wc-box");
    expect(box).toHaveAttribute("data-size", "large");
    expect(box.className).not.toMatch(/translate-x|transition|right-0/);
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

  it("puts the focus back where it was, also for a box that has no trigger of its own", async () => {
    const user = userEvent.setup();
    function Row() {
      const [open, setOpen] = React.useState(false);
      return (
        <LanguageProvider initialLocale="en">
          <button onClick={() => setOpen(true)}>Product A</button>
          <Drawer open={open} onOpenChange={setOpen}>
            <DrawerContent title="Product" aria-describedby={undefined}>
              <input aria-label="Name" />
            </DrawerContent>
          </Drawer>
        </LanguageProvider>
      );
    }
    render(<Row />);
    await user.click(screen.getByRole("button", { name: "Product A" }));
    await user.click(screen.getByLabelText("Name"));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Product A" })).toHaveFocus();
  });

  it("keeps its title and content while it fades away, though the caller has cleared them", () => {
    // a browser with motion: Radix keeps the box until its closing animation ends
    const real = window.getComputedStyle.bind(window);
    const spy = vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element, pseudo?: string | null) => {
      const style = real(el, pseudo);
      if (!(el instanceof HTMLElement) || !el.classList.contains("wc-box")) return style;
      return new Proxy(style, { get: (target, prop) => (prop === "animationName" ? `box-${el.dataset.state}` : Reflect.get(target, prop, target)) });
    });
    const box = (product: string | null) => (
      <LanguageProvider initialLocale="en">
        <Drawer open={product !== null}>
          <DrawerContent title={product ?? ""} aria-describedby={undefined}>
            {product ? <p>Lots of {product}</p> : null}
          </DrawerContent>
        </Drawer>
      </LanguageProvider>
    );
    const view = render(box("Product A"));
    view.rerender(box("Product B"));
    expect(screen.getByText("Lots of Product B")).toBeInTheDocument();
    view.rerender(box(null));
    const closing = document.querySelector(".wc-box")!;
    expect(closing).toHaveAttribute("data-state", "closed");
    expect(closing).toHaveTextContent("Product B");
    expect(closing).toHaveTextContent("Lots of Product B");
    spy.mockRestore();
  });
});
