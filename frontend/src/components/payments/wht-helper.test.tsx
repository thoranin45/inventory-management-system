import * as React from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { WhtHelper, withhold, type WhtDocument } from "./wht-helper";

const vat: WhtDocument = { balance: "1070.00", vat_amount: "70.00", grand_total: "1070.00" };
const plain: WhtDocument = { balance: "12345.67", vat_amount: "0.00", grand_total: "12345.67" };

describe("withhold", () => {
  it.each([
    ["the whole of a VAT invoice", "1070.00", vat, "3", { base: "1000.00", wht: "30.00", amount: "1040.00" }],
    ["half of it", "535.00", vat, "3", { base: "500.00", wht: "15.00", amount: "520.00" }],
    ["a document without VAT, rounded half up", "12345.67", plain, "5", { base: "12345.67", wht: "617.28", amount: "11728.39" }],
    ["one third, to the satang", "356.67", vat, "1", { base: "333.34", wht: "3.33", amount: "353.34" }],
    ["a document of nothing", "0.00", { balance: "0.00", vat_amount: "0.00", grand_total: "0.00" }, "3", { base: "0.00", wht: "0.00", amount: "0.00" }],
  ])("takes the tax off %s", (_name, settled, doc, percent, expected) => {
    expect(withhold(settled, doc as WhtDocument, percent)).toEqual(expected);
  });
});

describe("WhtHelper", () => {
  function Line({ start }: { start: { amount: string; wht: string } }) {
    const [v, setV] = React.useState(start);
    return (
      <>
        <WhtHelper doc={vat} amount={v.amount || "0"} wht={v.wht || "0"} onApply={setV} />
        <p data-testid="line">{`${v.amount}|${v.wht}`}</p>
        <button type="button" onClick={() => setV({ ...v, amount: "900.00" })}>type</button>
      </>
    );
  }
  const line = () => screen.getByTestId("line").textContent;

  it("switches between rates without changing what the line settles, and back to none", async () => {
    render(<Line start={{ amount: "1070.00", wht: "" }} />);
    expect(screen.queryByRole("button", { name: "No tax" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "3% services" }));
    expect(line()).toBe("1040.00|30.00");
    expect(screen.getByRole("status")).toHaveTextContent("3% of ฿1,000.00 (before VAT)");
    expect(screen.getByRole("button", { name: "3% services" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: "5% rent" }));
    expect(line()).toBe("1020.00|50.00");
    await userEvent.click(screen.getByRole("button", { name: "No tax" }));
    expect(line()).toBe("1070.00|");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("drops its note when another amount is typed", async () => {
    render(<Line start={{ amount: "1070.00", wht: "" }} />);
    await userEvent.click(screen.getByRole("button", { name: "1% transport" }));
    expect(screen.getByRole("status")).toHaveTextContent("1% of");
    await userEvent.click(screen.getByRole("button", { name: "type" }));
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(screen.getByRole("button", { name: "1% transport" })).toHaveAttribute("aria-pressed", "false");
  });
});
