import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { LinkedDocument } from "@/lib/api/schemas/document-trail";
import { LinkedDocuments } from "./linked-documents";

const invoice: LinkedDocument = {
  kind: "INVOICE",
  id: 110,
  number: "INV-2026-0110",
  status: "ISSUED",
  payment_status: "UNPAID",
  amount: "11636.25",
  balance: "11636.25",
  is_overdue: false,
  due_date: "2027-01-15",
};

describe("LinkedDocuments", () => {
  it("a long amount wraps instead of running into the document's number", () => {
    render(<LinkedDocuments links={[invoice]} />);
    const line = within(screen.getByRole("listitem"));
    const number = line.getByText("INV-2026-0110");
    // the number never breaks, so its column may not get narrower than it; what is owed gives way
    expect(number).toHaveClass("whitespace-nowrap");
    expect(number.parentElement).toHaveClass("min-w-min");
    expect(line.getByText(/11,636\.25/)).toHaveClass("min-w-0");
  });
});
