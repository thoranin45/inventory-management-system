import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { LanguageProvider } from "@/lib/i18n/client";
import { DateInput } from "./date-input";

function Harness({
  locale,
  start = "",
  min,
  max,
  onChange,
  presets,
}: {
  locale: "th" | "en";
  start?: string;
  min?: string;
  max?: string;
  onChange?: (v: string) => void;
  presets?: { label: string; iso: string }[];
}) {
  const [v, setV] = React.useState(start);
  return (
    <LanguageProvider initialLocale={locale}>
      <label htmlFor="d">Due date</label>
      <DateInput
        id="d"
        value={v}
        min={min}
        max={max}
        presets={presets}
        onChange={(next) => {
          onChange?.(next);
          setV(next);
        }}
      />
      <output data-testid="value">{v}</output>
    </LanguageProvider>
  );
}

describe("DateInput (UI pack 2)", () => {
  it("Thai: shows the value as dd/mm/BE and the calendar opens on that month in BE", async () => {
    render(<Harness locale="th" start="2027-09-30" />);
    expect(screen.getByLabelText("Due date")).toHaveValue("30/09/2570");
    await userEvent.click(screen.getByRole("button", { name: "เปิดปฏิทิน" }));
    const grid = screen.getByRole("grid", { name: "กันยายน 2570" });
    // Sunday first, and the chosen day is marked
    expect(within(grid).getAllByRole("columnheader")[0]).toHaveTextContent("อา");
    const chosen = within(grid).getByRole("button", { name: "พฤหัสบดี 30 กันยายน 2570" });
    expect(chosen.closest("[role=gridcell]")).toHaveAttribute("aria-selected", "true");
  });

  it("picking a day gives the Gregorian ISO value and closes the calendar", async () => {
    const onChange = vi.fn();
    render(<Harness locale="th" start="2027-09-30" onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: "เปิดปฏิทิน" }));
    await userEvent.click(screen.getByRole("button", { name: "จันทร์ 13 กันยายน 2570" }));
    expect(onChange).toHaveBeenLastCalledWith("2027-09-13");
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Due date")).toHaveValue("13/09/2570");
  });

  it("keyboard: arrows move by day and week, PageDown by month, Enter picks", async () => {
    const onChange = vi.fn();
    render(<Harness locale="en" start="2027-01-31" onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: "Open calendar" }));
    // focus starts on the chosen day
    expect(screen.getByRole("button", { name: /\s31 January 2027$/ })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("grid", { name: "February 2027" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /\s1 February 2027$/ })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("button", { name: /\s8 February 2027$/ })).toHaveFocus();
    await userEvent.keyboard("{PageDown}");
    expect(screen.getByRole("button", { name: /\s8 March 2027$/ })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onChange).toHaveBeenLastCalledWith("2027-03-08");
  });

  it("days outside min/max cannot be picked; a typed date outside them is flagged", async () => {
    render(<Harness locale="en" start="2027-03-10" min="2027-03-05" max="2027-03-20" />);
    await userEvent.click(screen.getByRole("button", { name: "Open calendar" }));
    expect(screen.getByRole("button", { name: /\s4 March 2027$/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /\s21 March 2027$/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /\s20 March 2027$/ })).toBeEnabled();
    await userEvent.keyboard("{Escape}");
    fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "25/03/2027" } });
    expect(screen.getByRole("alert")).toHaveTextContent("outside the allowed range");
    expect(screen.getByLabelText("Due date")).toHaveAttribute("aria-invalid", "true");
  });

  it("Clear empties the value; typing a partial date keeps the text and the value stays empty", async () => {
    const onChange = vi.fn();
    render(<Harness locale="th" start="2027-09-30" onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: "เปิดปฏิทิน" }));
    await userEvent.click(screen.getByRole("button", { name: "ล้าง" }));
    expect(onChange).toHaveBeenLastCalledWith("");
    expect(screen.getByLabelText("Due date")).toHaveValue("");
    const input = screen.getByLabelText("Due date");
    await userEvent.type(input, "15/1");
    expect(input).toHaveValue("15/1");
    expect(screen.getByTestId("value")).toHaveTextContent("");
    await userEvent.type(input, "0/2569");
    expect(screen.getByTestId("value")).toHaveTextContent("2026-10-15");
  });

  it("a from/to pair draws the range: start tinted, end solid, days between in the band", async () => {
    render(
      <LanguageProvider initialLocale="en">
        <DateInput id="to" ariaLabel="To" value="2027-03-12" rangeStart="2027-03-08" rangeEnd="2027-03-12" onChange={vi.fn()} />
      </LanguageProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Open calendar" }));
    const day = (d: number) => screen.getByRole("button", { name: new RegExp(`\\s${d} March 2027$`) });
    expect(day(8)).toHaveClass("wc-cal-day-start");
    expect(day(12)).toHaveClass("wc-cal-day-solid");
    expect(day(10).className).not.toMatch(/wc-cal-day-(start|solid)/);
    expect(day(10).closest("[role=gridcell]")).toHaveClass("bg-[var(--accent-subtle)]");
    expect(day(13).closest("[role=gridcell]")).not.toHaveClass("bg-[var(--accent-subtle)]");
    for (const d of [8, 12]) expect(day(d).closest("[role=gridcell]")).toHaveAttribute("aria-selected", "true");
  });

  it("follows an outside change of the value (form reset)", () => {
    const { rerender } = render(
      <LanguageProvider initialLocale="en">
        <DateInput id="r" ariaLabel="Date" value="2027-01-02" onChange={vi.fn()} />
      </LanguageProvider>,
    );
    expect(screen.getByRole("textbox", { name: "Date" })).toHaveValue("02/01/2027");
    rerender(
      <LanguageProvider initialLocale="en">
        <DateInput id="r" ariaLabel="Date" value="" onChange={vi.fn()} />
      </LanguageProvider>,
    );
    expect(screen.getByRole("textbox", { name: "Date" })).toHaveValue("");
  });

  it("UI pack 3: quick dates beside the calendar pick in one click; the chosen one is marked", async () => {
    const onChange = vi.fn();
    const presets = [
      { label: "สิ้นเดือนที่แล้ว", iso: "2026-11-30" },
      { label: "สิ้นปีที่แล้ว", iso: "2025-12-31" },
      { label: "ปีหน้า", iso: "2027-12-31" },
    ];
    render(<Harness locale="th" start="2026-12-11" max="2026-12-31" presets={presets} onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: "เปิดปฏิทิน" }));
    const group = screen.getByRole("group", { name: "วันที่ด่วน" });
    expect(within(group).getByRole("button", { name: /สิ้นเดือนที่แล้ว/ })).toHaveTextContent("30 พ.ย. 2569");
    // outside max: cannot be picked
    expect(within(group).getByRole("button", { name: /ปีหน้า/ })).toBeDisabled();
    await userEvent.click(within(group).getByRole("button", { name: /สิ้นเดือนที่แล้ว/ }));
    expect(onChange).toHaveBeenLastCalledWith("2026-11-30");
    expect(screen.getByLabelText("Due date")).toHaveValue("30/11/2569");
    await userEvent.click(screen.getByRole("button", { name: "เปิดปฏิทิน" }));
    expect(screen.getByRole("button", { name: /สิ้นเดือนที่แล้ว/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /สิ้นปีที่แล้ว/ })).toHaveAttribute("aria-pressed", "false");
  });

  it("without presets the calendar shows no quick-date group", async () => {
    render(<Harness locale="en" start="2026-12-11" />);
    await userEvent.click(screen.getByRole("button", { name: "Open calendar" }));
    expect(screen.queryByRole("group", { name: "Quick dates" })).not.toBeInTheDocument();
  });
});
