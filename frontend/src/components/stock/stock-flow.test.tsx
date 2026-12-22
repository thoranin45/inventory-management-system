import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { LanguageProvider } from "@/lib/i18n/client";
import type { DailyInOut } from "@/lib/api/schemas/inventory-movements";

let result: Record<string, unknown>;
const asked = vi.fn();
vi.mock("@/lib/query/hooks", () => ({
  DAILY_IN_OUT_DAYS: 14,
  useDailyInOut: (id?: number) => (asked(id), result),
}));

import { StockFlow, axisStep } from "./stock-flow";

const day = (n: number, over: Partial<DailyInOut["days"][number]> = {}) => ({
  date: new Date(Date.UTC(2026, 10, 24 + n)).toISOString().slice(0, 10), // from 24 Nov
  lines_in: 0, lines_out: 0, quantity_in: "0.000", quantity_out: "0.000", ...over,
});
const DAYS = Array.from({ length: 14 }, (_, n) =>
  n === 2 ? day(n, { lines_in: 6, quantity_in: "1200.500" })
  : n === 13 ? day(n, { lines_in: 1, lines_out: 3, quantity_in: "10.000", quantity_out: "400.250" })
  : day(n),
);
const loaded = (days: unknown[]) => ({ data: { from_date: "2026-11-24", to_date: "2026-12-07", days }, isLoading: false, isError: false, error: null, refetch: vi.fn() });

const show = (ui: React.ReactElement, locale: "en" | "th" = "en") => render(<LanguageProvider initialLocale={locale}>{ui}</LanguageProvider>);
const bar = (date: string, side: "in" | "out") =>
  document.querySelector<HTMLElement>(`[data-day="${date}"] [data-side="${side}"]`);

beforeEach(() => {
  asked.mockReset();
  result = loaded(DAYS);
});

describe("StockFlow", () => {
  it("counts movements for all products, on one scale for in and out", () => {
    show(<StockFlow />);
    expect(asked).toHaveBeenCalledWith(undefined);
    expect(screen.getByText(/count stock movements of all products\. Adjustments and returns are included/)).toBeInTheDocument();
    // step 2: three lines above the baseline, two below it
    expect(bar("2026-11-26", "in")?.style.height).toBe("60%");
    expect(bar("2026-12-07", "in")?.style.height).toBe("10%");
    expect(bar("2026-12-07", "out")?.style.height).toBe("30%");
    expect(bar("2026-11-26", "out")).toBeNull(); // nothing went out: no mark
    const totals = screen.getAllByRole("list")[0];
    expect(within(totals).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["In7", "Out3"]);
  });

  it("shows exact quantities in the product's unit, also as a table", () => {
    show(<StockFlow product={{ id: 9, unit: "ขวด" }} />, "th");
    expect(asked).toHaveBeenCalledWith(9);
    expect(screen.getByText(/หน่วยเป็นขวด/)).toBeInTheDocument();
    const rows = within(screen.getByRole("table", { hidden: true })).getAllByRole("row", { hidden: true });
    expect(rows).toHaveLength(15);
    expect(rows[3]).toHaveTextContent("26 พ.ย. 25691,200.5000.000");
    expect(rows[14]).toHaveTextContent("7 ธ.ค. 256910.000400.250");
  });

  it("gives each day's numbers to a pointer and to the arrow keys", async () => {
    show(<StockFlow />);
    expect(screen.queryByTestId("flow-tip")).not.toBeInTheDocument();
    fireEvent.pointerEnter(bar("2026-11-26", "in")!.parentElement!);
    expect(screen.getByTestId("flow-tip")).toHaveTextContent("26 Nov 20266In0Out");
    const picker = screen.getByRole("slider", { name: /arrow keys/ });
    fireEvent.pointerLeave(picker);
    expect(screen.queryByTestId("flow-tip")).not.toBeInTheDocument();

    // a tap: the finger lifts (leave) before the chart gets the focus
    fireEvent.pointerDown(bar("2026-11-26", "in")!.parentElement!);
    fireEvent(picker, Object.assign(new MouseEvent("pointerout", { bubbles: true }), { pointerType: "touch" }));
    fireEvent.focus(picker);
    expect(screen.getByTestId("flow-tip")).toHaveTextContent("26 Nov 2026");
    fireEvent.blur(picker);

    await userEvent.tab(); // starts at today
    expect(picker).toHaveFocus();
    expect(picker).toHaveAttribute("aria-valuetext", "07 Dec 2026: in 1, out 3");
    await userEvent.keyboard("{ArrowRight}{ArrowLeft}");
    expect(picker).toHaveAttribute("aria-valuetext", "06 Dec 2026: in 0, out 0");
    await userEvent.keyboard("{Home}");
    expect(screen.getByTestId("flow-tip")).toHaveTextContent("24 Nov 2026");
  });

  it("says so when nothing moved, and offers a retry after an error", async () => {
    result = loaded(Array.from({ length: 14 }, (_, n) => day(n)));
    const { unmount } = show(<StockFlow />);
    expect(screen.getByText("No stock went in or out in the last 14 days")).toBeInTheDocument();
    unmount();
    const refetch = vi.fn();
    result = { data: undefined, isLoading: false, isError: true, error: new Error("boom"), refetch };
    show(<StockFlow />);
    await userEvent.click(screen.getByRole("button", { name: /retry|try again/i }));
    expect(refetch).toHaveBeenCalled();
  });
});

describe("axisStep", () => {
  it("is a round number with at most three lines on the taller side", () => {
    for (const largest of [1, 2, 3, 4, 7, 10, 29, 30, 31, 299, 1200.5, 98765]) {
      const step = axisStep(largest, true);
      expect(Math.ceil(largest / step - 1e-9), String(largest)).toBeLessThanOrEqual(3);
      expect([1, 2, 5]).toContain(Number(String(step).replace(/0+$/, "")));
    }
    expect(axisStep(0.3, false)).toBeCloseTo(0.1);
    expect(axisStep(1, true)).toBe(1);
  });
});
