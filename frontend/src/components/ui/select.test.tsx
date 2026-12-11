import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { LanguageProvider } from "@/lib/i18n/client";
import { Select, type SelectOption } from "./select";

const FEW: SelectOption[] = [
  { value: "", label: "All warehouses" },
  { value: "1", code: "WH-A", label: "Main store" },
  { value: "2", code: "OLD", label: "Closed depot (inactive)" },
  { value: "3", label: "Locked", disabled: true },
];

function Harness({ options = FEW, start = "", onChange }: { options?: SelectOption[]; start?: string; onChange?: (v: string) => void }) {
  const [v, setV] = React.useState(start);
  return (
    <LanguageProvider initialLocale="en">
      <label htmlFor="wh">Warehouse</label>
      <Select
        id="wh"
        value={v}
        options={options}
        onChange={(next) => {
          onChange?.(next);
          setV(next);
        }}
      />
    </LanguageProvider>
  );
}

describe("Select (UI pack 2)", () => {
  it("is a labelled select-only combobox showing the chosen option", () => {
    render(<Harness start="1" />);
    const trigger = screen.getByRole("combobox", { name: "Warehouse" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveAttribute("data-value", "1");
    expect(trigger).toHaveTextContent("WH-A · Main store");
  });

  it("opens a listbox, marks the chosen option, and picks with the pointer", async () => {
    const onChange = vi.fn();
    render(<Harness start="1" onChange={onChange} />);
    await userEvent.click(screen.getByRole("combobox", { name: "Warehouse" }));
    const list = screen.getByRole("listbox");
    expect(within(list).getByRole("option", { name: /Main store/ })).toHaveAttribute("aria-selected", "true");
    // the code and the label read as one text, like the old native option
    expect(within(list).getAllByRole("option").map((o) => o.textContent)).toContain("OLD · Closed depot (inactive)");
    await userEvent.click(within(list).getByRole("option", { name: /Closed depot/ }));
    expect(onChange).toHaveBeenLastCalledWith("2");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Warehouse" })).toHaveAttribute("data-value", "2");
  });

  it("never picks a disabled option", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.click(screen.getByRole("combobox", { name: "Warehouse" }));
    await userEvent.click(screen.getByRole("option", { name: "Locked" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("works from the keyboard: ArrowDown opens, arrows skip disabled items, Enter picks, focus returns", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const trigger = screen.getByRole("combobox", { name: "Warehouse" });
    trigger.focus();
    await userEvent.keyboard("{ArrowDown}");
    const list = screen.getByRole("listbox");
    // starts on the chosen option ("All warehouses")
    expect(list.getAttribute("aria-activedescendant")).toBe("wh-list-0");
    await userEvent.keyboard("{End}");
    // "Locked" (index 3) is disabled, so End stops on index 2
    expect(list.getAttribute("aria-activedescendant")).toBe("wh-list-2");
    await userEvent.keyboard("{ArrowUp}{Enter}");
    expect(onChange).toHaveBeenLastCalledWith("1");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("Escape closes without changing the value", async () => {
    const onChange = vi.fn();
    render(<Harness start="1" onChange={onChange} />);
    await userEvent.click(screen.getByRole("combobox", { name: "Warehouse" }));
    await userEvent.keyboard("{ArrowDown}{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("a long list (more than 8) gets a search box that filters by code and label", async () => {
    const many: SelectOption[] = Array.from({ length: 12 }, (_, i) => ({
      value: String(i + 1),
      code: `C-${String(i + 1).padStart(2, "0")}`,
      label: i === 10 ? "Chocolate milk" : `Item ${i + 1}`,
    }));
    const onChange = vi.fn();
    render(<Harness options={many} onChange={onChange} />);
    await userEvent.click(screen.getByRole("combobox", { name: "Warehouse" }));
    const search = screen.getByRole("textbox", { name: "Search…" });
    expect(search).toHaveFocus();
    await userEvent.type(search, "choco");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    await userEvent.keyboard("{Enter}");
    expect(onChange).toHaveBeenLastCalledWith("11");
    await userEvent.click(screen.getByRole("combobox", { name: "Warehouse" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Search…" }), "C-03");
    expect(screen.getByRole("option")).toHaveTextContent("Item 3");
    await userEvent.clear(screen.getByRole("textbox", { name: "Search…" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Search…" }), "zzz");
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    expect(screen.getByText("No matches")).toBeInTheDocument();
  });

  it("a disabled select does not open", async () => {
    render(
      <LanguageProvider initialLocale="en">
        <Select id="loc" ariaLabel="Location" value="" options={FEW} onChange={vi.fn()} disabled />
      </LanguageProvider>,
    );
    const trigger = screen.getByRole("combobox", { name: "Location" });
    expect(trigger).toBeDisabled();
    await userEvent.click(trigger);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
