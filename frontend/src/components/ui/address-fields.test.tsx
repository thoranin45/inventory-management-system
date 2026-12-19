import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { LanguageProvider } from "@/lib/i18n/client";
import { emptyAddressParts, type AddressPartsValue } from "@/lib/thai-address";
import { AddressFields } from "./address-fields";

function Harness({
  initial = emptyAddressParts(),
  onChange,
  ...rest
}: {
  initial?: AddressPartsValue;
  onChange?: (v: AddressPartsValue) => void;
} & Partial<React.ComponentProps<typeof AddressFields>>) {
  const [value, setValue] = React.useState(initial);
  return (
    <AddressFields
      idPrefix="t-address"
      legend="Address"
      value={value}
      onChange={(v) => {
        setValue(v);
        onChange?.(v);
      }}
      {...rest}
    />
  );
}

describe("AddressFields", () => {
  it("is a labelled group with every part, and previews how it prints", async () => {
    render(<Harness />);
    const group = screen.getByRole("group", { name: "Address" });
    expect(group).toBeInTheDocument();
    for (const label of [/^House no/, /^Subdistrict/, /^District/, /^Province/, /^Postal code/]) {
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    }
    expect(screen.queryByTestId("address-prints-as")).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/^House no/), "1 ถนนสุขุมวิท");
    await userEvent.type(screen.getByLabelText(/^Province/), "กรุงเทพมหานคร");
    expect(screen.getByTestId("address-prints-as")).toHaveTextContent("Prints as 1 ถนนสุขุมวิท กรุงเทพมหานคร");
  });

  it("suggests areas while typing a subdistrict and fills the rest on Enter", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const sub = screen.getByRole("combobox", { name: /^Subdistrict/ });
    expect(sub).toHaveAttribute("aria-expanded", "false");
    await userEvent.type(sub, "สุเทพ");
    const list = await screen.findByRole("listbox", { name: "Matching areas" }, { timeout: 4000 });
    expect(list).toHaveTextContent("สุเทพ · เมืองเชียงใหม่ · เชียงใหม่");
    expect(sub).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^District/)).toHaveValue("เมืองเชียงใหม่");
    expect(screen.getByLabelText(/^Province/)).toHaveValue("เชียงใหม่");
    expect(screen.getByLabelText(/^Postal code/)).toHaveValue("50200");
    expect(onChange).toHaveBeenLastCalledWith({
      ...emptyAddressParts(),
      subdistrict: "สุเทพ",
      district: "เมืองเชียงใหม่",
      province: "เชียงใหม่",
      postal_code: "50200",
    });
  });

  it("suggests by postal code and picks with the mouse", async () => {
    render(<Harness />);
    await userEvent.type(screen.getByRole("combobox", { name: /^Postal code/ }), "50200");
    const options = await screen.findAllByRole("option", {}, { timeout: 4000 });
    expect(options.length).toBeGreaterThan(1);
    const suthep = options.find((o) => o.textContent?.startsWith("สุเทพ"))!;
    await userEvent.pointer({ keys: "[MouseLeft>]", target: suthep });
    expect(screen.getByLabelText(/^Subdistrict/)).toHaveValue("สุเทพ");
  });

  it("brings the opened list on screen once, and spans the area fields", async () => {
    const calls: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      calls.push(this);
    };
    try {
      render(<Harness />);
      await userEvent.type(screen.getByRole("combobox", { name: /^Postal code/ }), "50200");
      const list = await screen.findByRole("listbox", {}, { timeout: 4000 });
      // Only the list itself: scrolling an option too would stop the page's
      // smooth scroll half way. The scroll runs in an effect after the list is
      // in the DOM, so wait for it (a loaded CI runner can see the list first).
      await waitFor(() => expect(calls).toEqual([list]));
      await userEvent.keyboard("{ArrowDown}{ArrowDown}");
      expect(calls).toEqual([list]);
      // Positioned against the grid of area fields, not the postal code input.
      expect(list.parentElement).not.toHaveClass("relative");
      expect(list.closest(".relative.grid")).not.toBeNull();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("Escape closes the list but not what the form sits in", async () => {
    const outer = vi.fn();
    render(
      <div onKeyDown={(e) => e.key === "Escape" && outer()}>
        <Harness />
      </div>,
    );
    await userEvent.type(screen.getByRole("combobox", { name: /^Subdistrict/ }), "สุเทพ");
    await screen.findByRole("listbox", {}, { timeout: 4000 });
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(outer).not.toHaveBeenCalled();
    // free text stays free text
    expect(screen.getByLabelText(/^Subdistrict/)).toHaveValue("สุเทพ");
    expect(screen.getByLabelText(/^District/)).toHaveValue("");
  });

  it("does not search a value loaded from the server, only what the user types", async () => {
    render(<Harness initial={{ ...emptyAddressParts(), subdistrict: "สุเทพ" }} />);
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("without suggestions the inputs are plain text boxes", () => {
    render(<Harness suggest={false} />);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByText(/pick from the list/)).not.toBeInTheDocument();
  });

  it("shows part errors next to the part and marks it invalid", () => {
    render(<Harness errors={{ postal_code: "Postal code must be 5 digits" }} />);
    const postal = screen.getByLabelText(/^Postal code/);
    expect(postal).toHaveAttribute("aria-invalid", "true");
    expect(postal).toHaveAccessibleDescription(expect.stringContaining("Postal code must be 5 digits"));
  });

  it("renders in Thai", async () => {
    render(
      <LanguageProvider initialLocale="th">
        <Harness />
      </LanguageProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText(/^ตำบล \/ แขวง/)).toBeInTheDocument());
    expect(screen.getByLabelText(/^รหัสไปรษณีย์/)).toBeInTheDocument();
    expect(screen.getByText(/พิมพ์ชื่อตำบลหรือรหัสไปรษณีย์/)).toBeInTheDocument();
  });
});
