import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Facts, Folded, Section, Sections } from "./parts";

describe("Facts", () => {
  it("shows what is known, and leaves out what is empty", () => {
    render(<Facts label="Details" facts={[{ label: "Due", value: "20/01/2027" }, { label: "Their PO", value: "" }, { label: "Promised", value: null }, { label: "Lines", value: 0 }]} />);
    const facts = within(screen.getByRole("region", { name: "Details" }));
    expect(facts.getAllByRole("term").map((e) => e.textContent)).toEqual(["Due", "Lines"]);
    expect(facts.getAllByRole("definition").map((e) => e.textContent)).toEqual(["20/01/2027", "0"]);
  });

  it("is not there without facts, unless they can be filled in", () => {
    const { container, rerender } = render(<Facts label="Details" facts={[{ label: "Due", value: null }]} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<Facts label="Details" facts={[]} action={<button type="button">Change</button>} />);
    expect(screen.getByRole("button", { name: "Change" })).toBeInTheDocument();
  });
});

describe("Sections and Folded", () => {
  it("are empty when nothing is in them, so that they draw no line", () => {
    const { container } = render(
      <>
        <Sections>{null}</Sections>
        <Folded>{false}</Folded>
      </>,
    );
    for (const part of Array.from(container.children)) {
      expect(part).toBeEmptyDOMElement();
      expect(part).toHaveClass("empty:hidden");
    }
  });

  it("a section is named by its heading", () => {
    render(<Section title="Ship to">here</Section>);
    expect(screen.getByRole("region", { name: "Ship to" })).toHaveTextContent("here");
    expect(screen.getByRole("heading", { level: 2, name: "Ship to" })).toBeInTheDocument();
  });
});
