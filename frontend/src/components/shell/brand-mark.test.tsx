import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { BrandMark } from "./brand-mark";

describe("BrandMark", () => {
  it("names the mark, and draws its letters in the colour of the text around it", () => {
    render(<BrandMark />);
    const mark = screen.getByRole("img", { name: "AKKRATHARA" });
    expect(mark.querySelectorAll('path[fill="currentColor"]')).toHaveLength(2);
    expect(screen.getByText("AKKRATHARA")).toBeInTheDocument();
  });

  it("is the mark alone when compact", () => {
    render(<BrandMark variant="compact" />);
    expect(screen.getByRole("img", { name: "AKKRATHARA" })).toBeInTheDocument();
    expect(screen.queryByText("AKKRATHARA")).toBeNull();
  });
});
