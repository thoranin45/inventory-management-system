import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { LanguageProvider } from "@/lib/i18n/client";
import { FilterStrip, type FilterOption } from "./filter-strip";

const OPTIONS: FilterOption[] = [
  { key: "all", label: "All", count: 12 },
  { key: "draft", label: "Draft", count: 3 },
  { key: "issued", label: "Issued", count: 9 },
];

function Harness({ start = "all" }: { start?: string }) {
  const [v, setV] = React.useState(start);
  return (
    <LanguageProvider initialLocale="en">
      <FilterStrip ariaLabel="Status" options={OPTIONS} value={v} onChange={setV} />
    </LanguageProvider>
  );
}

/** Give the tabs a layout jsdom does not have: 80 px wide, 36 px tall, 2 px gaps. */
function fakeTabLayout() {
  const index = (el: HTMLElement) => [...(el.parentElement?.querySelectorAll('[role="tab"]') ?? [])].indexOf(el);
  const isTab = (el: HTMLElement) => el.getAttribute("role") === "tab";
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    return isTab(this) ? 80 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return isTab(this) ? 36 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
    return isTab(this) ? 2 + index(this) * 82 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
    return isTab(this) ? 2 : 0;
  });
}

afterEach(() => vi.restoreAllMocks());

describe("FilterStrip", () => {
  it("without a measured layout the active tab keeps its own highlight and no pill shows", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.queryByTestId("filter-strip-pill")).toBeNull();
    expect(screen.getByRole("tab", { name: /All/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: /All/ })).toHaveClass("bg-[var(--surface)]");

    await user.click(screen.getByRole("tab", { name: /Draft/ }));
    expect(screen.getByRole("tab", { name: /Draft/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: /Draft/ })).toHaveClass("bg-[var(--surface)]");
    expect(screen.getByRole("tab", { name: /All/ })).not.toHaveClass("bg-[var(--surface)]");
  });

  it("scrolls the strip to a chosen tab that is cut off", async () => {
    fakeTabLayout();
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(120);
    const user = userEvent.setup();
    render(<Harness start="issued" />); // from 166 to 246 px
    const strip = screen.getByRole("tablist");
    expect(strip.scrollLeft).toBe(126);
    await user.click(screen.getByRole("tab", { name: /All/ }));
    expect(strip.scrollLeft).toBe(2);
  });

  it("one highlight sits under the active tab and glides to the next one", async () => {
    fakeTabLayout();
    const user = userEvent.setup();
    render(<Harness start="draft" />);

    const pill = screen.getByTestId("filter-strip-pill");
    expect(pill).toHaveAttribute("aria-hidden", "true");
    // placed under "Draft" (second tab) at once, without gliding in from the left
    expect(pill.style.transform).toBe("translate(84px, 2px)");
    expect(pill.style.width).toBe("80px");
    expect(pill.style.height).toBe("36px");
    // the tab itself no longer paints a highlight of its own
    expect(screen.getByRole("tab", { name: /Draft/ })).not.toHaveClass("bg-[var(--surface)]");

    expect(pill).not.toHaveAttribute("data-glide");

    await user.click(screen.getByRole("tab", { name: /Issued/ }));
    expect(screen.getByTestId("filter-strip-pill")).toHaveAttribute("data-glide");
    expect(screen.getByRole("tab", { name: /Issued/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("filter-strip-pill").style.transform).toBe("translate(166px, 2px)");
    expect(screen.getAllByTestId("filter-strip-pill")).toHaveLength(1);
  });

  it("follows a tab that only changed size at once, without gliding", () => {
    fakeTabLayout();
    const strip = (count: number) => (
      <LanguageProvider initialLocale="en">
        <FilterStrip value="draft" onChange={() => undefined} options={[OPTIONS[0], { ...OPTIONS[1], count }]} />
      </LanguageProvider>
    );
    const { rerender } = render(strip(3));
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(96);
    rerender(strip(1200));
    const pill = screen.getByTestId("filter-strip-pill");
    expect(pill.style.width).toBe("96px");
    expect(pill).not.toHaveAttribute("data-glide");
  });

  it("moves on the click itself, while the page is still preparing its new list", async () => {
    fakeTabLayout();
    let open: () => void = () => undefined;
    const gate = new Promise<void>((r) => (open = r));
    // a page that is busy (a slow address change) before it shows the new tab
    function SlowPage() {
      const [v, setV] = React.useState("all");
      const change = (key: string) =>
        React.startTransition(async () => {
          await gate;
          React.startTransition(() => setV(key));
        });
      return (
        <LanguageProvider initialLocale="en">
          <FilterStrip options={OPTIONS} value={v} onChange={change} />
          <p>{`list: ${v}`}</p>
        </LanguageProvider>
      );
    }
    const user = userEvent.setup();
    render(<SlowPage />);
    await user.click(screen.getByRole("tab", { name: /Issued/ }));
    expect(screen.getByRole("tab", { name: /Issued/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("filter-strip-pill").style.transform).toBe("translate(166px, 2px)");
    expect(screen.getByText("list: all")).toBeInTheDocument();
    await act(async () => open());
    expect(await screen.findByText("list: issued")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Issued/ })).toHaveAttribute("aria-selected", "true");
  });

  it("keeps the tabs above the highlight and the tablist as its positioning box", () => {
    fakeTabLayout();
    render(<Harness />);
    expect(screen.getByRole("tablist", { name: "Status" })).toHaveClass("relative");
    for (const tab of screen.getAllByRole("tab")) expect(tab).toHaveClass("relative");
  });

  it("says the count as part of the tab's name and tints a count that needs action", () => {
    render(
      <LanguageProvider initialLocale="en">
        <FilterStrip
          ariaLabel="Requests"
          value="pending"
          onChange={() => undefined}
          options={[
            { key: "pending", label: "Pending", count: 2, attention: true },
            { key: "rejected", label: "Rejected", count: 0, attention: true },
            { key: "all", label: "All", count: 12 },
          ]}
        />
      </LanguageProvider>,
    );
    const pending = screen.getByRole("tab", { name: "Pending 2" });
    expect(pending.querySelector(".bg-\\[var\\(--warning-subtle\\)\\]")).not.toBeNull();
    // zero needs nothing: plain count
    expect(screen.getByRole("tab", { name: "Rejected 0" }).querySelector(".bg-\\[var\\(--warning-subtle\\)\\]")).toBeNull();
    expect(screen.getByRole("tab", { name: "All 12" })).toBeInTheDocument();
  });
});
