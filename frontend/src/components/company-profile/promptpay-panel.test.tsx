import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as React from "react";

import { ApiError } from "@/lib/api/errors";

const check: { data: Record<string, unknown> | undefined; isError: boolean; error: unknown } = {
  data: undefined,
  isError: false,
  error: undefined,
};
const calls: Array<[string | null | undefined, boolean]> = [];
vi.mock("@/lib/query/company-profile", () => ({
  usePromptPayCheck: (id: string | null | undefined, enabled: boolean) => {
    calls.push([id, enabled]);
    return check;
  },
}));

import { PromptPayPanel, QrSvg } from "./promptpay-panel";

const SAVED = "0105536092641";

function Harness({ initial = "", savedId = null as string | null, taxId = "", canEdit = true, error = "" }) {
  const [value, setValue] = React.useState(initial);
  return (
    <PromptPayPanel
      value={value}
      onChange={setValue}
      error={error || undefined}
      savedId={savedId}
      taxId={taxId}
      canEdit={canEdit}
      inputClassName=""
    />
  );
}

beforeEach(() => {
  check.data = undefined;
  check.isError = false;
  check.error = undefined;
  calls.length = 0;
});

describe("PromptPayPanel (I3)", () => {
  it("explains the field and shows no check box while nothing is set", () => {
    render(<Harness />);
    expect(screen.getByLabelText(/^PromptPay ID/)).toBeInTheDocument();
    expect(screen.getByText(/print a PromptPay QR with the amount still due/)).toBeInTheDocument();
    expect(screen.queryByTestId("promptpay-check")).not.toBeInTheDocument();
    expect(screen.queryByTestId("promptpay-warning")).not.toBeInTheDocument();
  });

  it("warns when the id is not the company tax id, and when it is a mobile number", async () => {
    render(<Harness taxId="0-1055-36092-64-1" />);
    const input = screen.getByLabelText(/^PromptPay ID/);
    await userEvent.type(input, "1111111111119");
    expect(screen.getByTestId("promptpay-warning")).toHaveTextContent(/not the company tax ID/);
    await userEvent.clear(input);
    await userEvent.type(input, "0-1055-36092-64-1");
    expect(screen.queryByTestId("promptpay-warning")).not.toBeInTheDocument();
    await userEvent.clear(input);
    await userEvent.type(input, "081-234-5678");
    expect(screen.getByTestId("promptpay-warning")).toHaveTextContent(/usually linked to a personal account/);
  });

  it("asks to save first when the typed id differs from the saved one", async () => {
    render(<Harness initial={SAVED} savedId={SAVED} />);
    expect(calls.at(-1)).toEqual([SAVED, true]);
    const input = screen.getByLabelText(/^PromptPay ID/);
    await userEvent.clear(input);
    await userEvent.type(input, "0812345678");
    expect(screen.getByText(/Save the changes first/)).toBeInTheDocument();
    expect(calls.at(-1)).toEqual([SAVED, false]);
  });

  it("shows the 1-baht QR, the payee to look for and the id once saved", () => {
    check.data = {
      promptpay_id: SAVED,
      promptpay_id_display: "0-1055-36092-64-1",
      payee: "บริษัท ตัวอย่าง จำกัด",
      amount: "1.00",
      payload: "000201",
      modules: ["1110", "0101", "1000", "0001"],
    };
    render(<Harness initial={SAVED} savedId={SAVED} />);
    const qr = screen.getByRole("img", { name: "PromptPay QR to check the account name" });
    expect(qr).toHaveAttribute("viewBox", "0 0 12 12");
    expect(screen.getByText(/Do not confirm the transfer/)).toBeInTheDocument();
    expect(screen.getByText("The payee should be บริษัท ตัวอย่าง จำกัด.")).toBeInTheDocument();
    expect(screen.getByText("PromptPay 0-1055-36092-64-1")).toBeInTheDocument();
  });

  it("shows the server's error when the check fails", () => {
    check.isError = true;
    check.error = new ApiError({ status: 404, message: "No PromptPay id is saved" });
    render(<Harness initial={SAVED} savedId={SAVED} />);
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("is read only without the check for non-admins", () => {
    render(<Harness initial={SAVED} savedId={SAVED} canEdit={false} />);
    expect(screen.getByLabelText(/^PromptPay ID/)).toBeDisabled();
    expect(screen.queryByTestId("promptpay-check")).not.toBeInTheDocument();
  });

  it("shows a translated validation error instead of the hint", () => {
    render(<Harness error="Enter a valid 13-digit tax ID or a 10-digit mobile number starting with 0" />);
    expect(screen.getByText(/Enter a valid 13-digit tax ID or a 10-digit mobile number/)).toBeInTheDocument();
    expect(screen.queryByText(/registered for PromptPay on the company bank account/)).not.toBeInTheDocument();
  });
});

describe("QrSvg", () => {
  it("draws dark runs as one path inside a 4-module white border", () => {
    const { container } = render(<QrSvg modules={["0110", "1000"]} size={100} label="qr" />);
    expect(container.querySelector("path")?.getAttribute("d")).toBe("M5 4h2v1h-2zM4 5h1v1h-1z");
    expect(container.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 10 10");
  });
});
