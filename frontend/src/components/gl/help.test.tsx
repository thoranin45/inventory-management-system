import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { Words } from "./help";

describe("Words", () => {
  it("explains a word with an example, by keyboard too, and closes with Escape", async () => {
    const user = userEvent.setup();
    render(<Words terms={["debit", "credit"]} />);
    await user.tab();
    const debit = screen.getByRole("button", { name: "What does “Debit” mean?" });
    expect(debit).toHaveFocus();
    await user.keyboard("{Enter}");
    const explanation = await screen.findByRole("dialog", { name: "Debit" });
    expect(explanation).toHaveTextContent("The left side of an entry.");
    expect(explanation).toHaveTextContent("Example: rent of 5,000 baht paid from the bank: debit rent 5,000.");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(debit).toHaveFocus();
  });
});
