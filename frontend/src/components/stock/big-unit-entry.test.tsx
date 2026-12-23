import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/query/products", () => ({ useProduct: () => ({ data: undefined }) }));

import { BigUnitEntry } from "./big-unit-entry";

const UNITS = [
  { unit_id: 3, unit_name: "pack", factor: "6.000" },
  { unit_id: 4, unit_name: "carton", factor: "12.000" },
];

function Host({ units = UNITS, start = "" }: { units?: typeof UNITS; start?: string }) {
  const [v, setV] = useState(start);
  return (
    <>
      <input aria-label="pieces" value={v} onChange={(e) => setV(e.target.value)} />
      <BigUnitEntry id="q" units={units} base="bottle" preferred={4} value={v} onChange={setV} />
    </>
  );
}
const count = () => screen.getByLabelText<HTMLInputElement>("Or count in");
const pieces = () => screen.getByLabelText<HTMLInputElement>("pieces");
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

describe("BigUnitEntry", () => {
  it("is not there for a product without packs or cartons", () => {
    render(<Host units={[]} />);
    expect(screen.queryByLabelText("Or count in")).not.toBeInTheDocument();
  });

  it("writes the pieces, and follows the field when that is typed in", () => {
    render(<Host start="24.000" />);
    expect(count()).toHaveValue("2");
    type(count(), "3");
    expect(pieces()).toHaveValue("36");
    type(count(), "1.");
    expect(count()).toHaveValue("1."); // half-typed text stays as typed
    expect(pieces()).toHaveValue("12");
    type(pieces(), "7");
    expect(count()).toHaveValue(""); // seven bottles are no count of cartons
    type(count(), "x");
    expect(pieces()).toHaveValue("7");
  });

  it("another unit counts the same pieces again", async () => {
    const user = userEvent.setup();
    render(<Host start="24" />);
    await user.click(screen.getByRole("combobox", { name: "Unit" }));
    await user.click(await screen.findByRole("option", { name: "pack (6 bottle)" }));
    expect(count()).toHaveValue("4");
    expect(pieces()).toHaveValue("24");
  });
});
