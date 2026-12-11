import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { LanguageProvider } from "@/lib/i18n/client";
import { DueIn, PaidProgress } from "./due-cells";

// 10 Dec 2026, 10:00 in Bangkok
const NOW = new Date("2026-12-10T03:00:00Z");
const wrap = (ui: React.ReactNode, locale: "en" | "th" = "en") =>
  render(<LanguageProvider initialLocale={locale}>{ui}</LanguageProvider>);

describe("DueIn", () => {
  it.each([
    ["2026-12-16", "Due in 6 days"],
    ["2026-12-10", "Due today"],
    ["2026-12-07", "3 days overdue"],
  ])("%s -> %s", (due, text) => {
    wrap(<DueIn dueDate={due} owed now={NOW} />);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("says nothing once nothing is owed, or without a date", () => {
    const { container } = wrap(
      <>
        <DueIn dueDate="2026-12-07" owed={false} now={NOW} />
        <DueIn dueDate={null} owed now={NOW} />
      </>,
    );
    expect(container.textContent).toBe("");
  });

  it("speaks Thai in the Thai UI", () => {
    wrap(<DueIn dueDate="2026-12-16" owed now={NOW} />, "th");
    expect(screen.getByText("อีก 6 วัน")).toBeInTheDocument();
  });
});

describe("PaidProgress", () => {
  it("part-paid: a bar and 'Paid ฿X of ฿Y'", () => {
    wrap(<PaidProgress paid="5000.00" total="9681.63" status="PARTIAL" />);
    expect(screen.getByRole("progressbar", { name: "Share paid" })).toHaveAttribute("aria-valuenow", "52");
    expect(screen.getByText(/^Paid/).textContent).toBe("Paid ฿5,000.00 of ฿9,681.63");
  });

  it.each([
    ["UNPAID", "0.00", "Unpaid"],
    ["PAID", "9681.63", "Paid in full"],
  ])("%s -> %s", (status, paid, text) => {
    wrap(<PaidProgress paid={paid} total="9681.63" status={status} />);
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("no payment status (draft or void): a dash", () => {
    const { container } = wrap(<PaidProgress paid={undefined} total="10.00" status={null} />);
    expect(container.textContent).toBe("—");
  });
});
