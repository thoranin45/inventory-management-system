import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// fix "today" so the presets are predictable; keep the other date helpers
vi.mock("@/lib/business-date", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/business-date")>()),
  businessToday: () => "2026-12-12",
}));

import { LanguageProvider } from "@/lib/i18n/client";
import { DateRangeInput } from "./date-range-input";

function Harness({
  locale = "en",
  from = "",
  to = "",
  required,
  onChange,
}: {
  locale?: "th" | "en";
  from?: string;
  to?: string;
  required?: boolean;
  onChange?: (r: { from: string; to: string }) => void;
}) {
  const [range, setRange] = React.useState({ from, to });
  return (
    <LanguageProvider initialLocale={locale}>
      <label htmlFor="r">Period</label>
      <DateRangeInput
        id="r"
        from={range.from}
        to={range.to}
        required={required}
        onChange={(next) => {
          onChange?.(next);
          setRange(next);
        }}
      />
      <output data-testid="value">{`${range.from}|${range.to}`}</output>
    </LanguageProvider>
  );
}

describe("DateRangeInput (UI pack 3c: one field instead of from + to)", () => {
  it("shows both ends in the user's calendar with the day count", () => {
    render(<Harness locale="th" from="2026-12-01" to="2026-12-12" />);
    expect(screen.getByLabelText("Period")).toHaveValue("01/12/2569 – 12/12/2569");
    expect(screen.getByText("12 วัน")).toBeInTheDocument();
  });

  it("picks the first and the last day on a two-month calendar", async () => {
    const onChange = vi.fn();
    render(<Harness from="2026-12-01" to="2026-12-12" onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: "Open calendar" }));
    // November and December side by side
    expect(screen.getByRole("grid", { name: "November 2026" })).toBeInTheDocument();
    const december = screen.getByRole("grid", { name: "December 2026" });
    // in either order: the later day first
    await userEvent.click(within(december).getByRole("button", { name: /\s20 December 2026$/ }));
    expect(screen.getByText("Pick the last day of the range")).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole("grid", { name: "November 2026" }))
      .getByRole("button", { name: /\s25 November 2026$/ }));
    expect(onChange).toHaveBeenLastCalledWith({ from: "2026-11-25", to: "2026-12-20" });
    expect(screen.getByLabelText("Period")).toHaveValue("25/11/2026 – 20/12/2026");
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
  });

  it("moves both months together", async () => {
    render(<Harness from="2026-12-01" to="2026-12-12" />);
    await userEvent.click(screen.getByRole("button", { name: "Open calendar" }));
    await userEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(screen.getByRole("grid", { name: "October 2026" })).toBeInTheDocument();
    expect(screen.getByRole("grid", { name: "November 2026" })).toBeInTheDocument();
    // one arrow per side
    expect(screen.getAllByRole("button", { name: "Previous month" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Next month" })).toHaveLength(1);
  });

  it("applies a preset in one click", async () => {
    const onChange = vi.fn();
    render(<Harness from="2026-12-01" to="2026-12-12" onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: "Open calendar" }));
    const presets = screen.getByRole("group", { name: "Quick dates" });
    expect(within(presets).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Today", "Last 7 days", "Last 30 days", "This month", "Last month", "This quarter", "This year",
    ]);
    await userEvent.click(within(presets).getByRole("button", { name: "Last month" }));
    expect(onChange).toHaveBeenLastCalledWith({ from: "2026-11-01", to: "2026-11-30" });
    expect(screen.getByText("30-day")).toBeInTheDocument();
  });

  it("takes a typed range, in Thai too", () => {
    const onChange = vi.fn();
    render(<Harness locale="th" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Period"), { target: { value: "1/12/2569 – 12/12/2569" } });
    expect(onChange).toHaveBeenLastCalledWith({ from: "2026-12-01", to: "2026-12-12" });
    fireEvent.blur(screen.getByLabelText("Period"));
    expect(screen.getByLabelText("Period")).toHaveValue("01/12/2569 – 12/12/2569");
  });

  it("flags a bad range and lets an optional range be cleared", async () => {
    render(<Harness from="2026-12-01" to="2026-12-12" />);
    const field = screen.getByLabelText("Period");
    fireEvent.change(field, { target: { value: "31/02/2026 – 1/3/2026" } });
    fireEvent.blur(field);
    expect(screen.getByRole("alert")).toHaveTextContent("Type the range as day/month/year – day/month/year.");
    expect(screen.getByTestId("value")).toHaveTextContent("2026-12-01|2026-12-12");

    await userEvent.click(screen.getByRole("button", { name: "Open calendar" }));
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByTestId("value")).toHaveTextContent("|");
    expect(field).toHaveValue("");
  });

  it("keeps both ends when required", async () => {
    render(<Harness from="2026-12-01" to="2026-12-12" required />);
    const field = screen.getByLabelText("Period");
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.blur(field);
    expect(field).toHaveValue("01/12/2026 – 12/12/2026");
    expect(screen.getByTestId("value")).toHaveTextContent("2026-12-01|2026-12-12");
    await userEvent.click(screen.getByRole("button", { name: "Open calendar" }));
    expect(screen.queryByRole("button", { name: "Clear" })).not.toBeInTheDocument();
  });
});
