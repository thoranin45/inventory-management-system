import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";

const session = { user: { id: 1, username: "owner", role: "ADMIN", can_see_pay: true }, logout: vi.fn() };
const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() };
vi.mock("@/components/session-provider", () => ({ useSession: () => session }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/payroll", useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

type Call = { path: string; method: string; json?: unknown };
const calls: Call[] = [];
/** "METHOD path" → what the server answers; a function may throw */
let answers: Record<string, unknown> = {};
vi.mock("@/lib/api/browser", () => ({
  bffJson: async (path: string, schema: { parse: (v: unknown) => unknown }, options: { method?: string; json?: unknown } = {}) => {
    const method = options.method ?? "GET";
    const key = `${method} ${path.replace("/api/bff/", "")}`;
    calls.push({ path: path.replace("/api/bff/", ""), method, json: options.json });
    if (!(key in answers)) throw new ApiError({ status: 404, message: `no answer for ${key}` });
    const answer = answers[key];
    return schema.parse({ data: typeof answer === "function" ? answer() : answer });
  },
}));

import { employeeProblems, amountOf } from "./employee-form";
import { EmployeesView } from "./employees-view";
import { EmployeePage } from "./employee-page";
import { PayRunPage } from "./pay-run-page";
import { PayRunsView } from "./pay-runs-view";

const access = { can_see_pay: true, can_claim: false, holders: ["owner"] };
const rate = { id: 5, effective_from: "2026-12-01", pay_basis: "MONTHLY", amount: "30000.00" };
const owner = {
  id: 1, employee_code: "EMP-2026-0001", kind: "OWNER", full_name: "ธร ทดสอบ", nickname: null, position: "เจ้าของร้าน", start_date: "2026-12-01",
  end_date: null, is_active: true, current_rate: rate,
};
const detail = {
  ...owner, full_name: "นายธร ทดสอบ", title: "นาย", first_name: "ธร", last_name: "ทดสอบ", national_id: "1101700230708", phone: null, address: null, bank_name: null, bank_account_no: null,
  user_id: null, username: null, notes: null, rates: [{ ...rate, can_remove: false, can_correct: false }], can_delete: false, kind_locked: true, payments: [],
};
const item = {
  id: 9, line_no: 1, employee_id: 1, employee_code: "EMP-2026-0001", full_name: "ธร ทดสอบ", position: null, bank_name: null, bank_account_no: null, kind: "OWNER",
  pay_basis: "MONTHLY", rate: "30000.00", days: null, gross: "30000.00", net: "30000.00",
};
const run = {
  id: 4, run_number: null, status: "DRAFT", period_month: "2026-12-01", headcount: 1, gross_total: "30000.00", net_total: "30000.00", pay_date: null, method: null,
  created_at: "2026-12-30T08:00:00Z", reference: null, notes: null, void_reason: null, created_by: "owner", confirmed_at: null, confirmed_by: null, paid_at: null,
  paid_by: null, voided_at: null, voided_by: null, ledger: null, drawings_total: "30000.00", wages_total: "0.00", items: [item],
};
const setup = { enabled: true, start_date: "2026-01-01", start_date_lock: null, rules: [] };

const show = (ui: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const sent = (method: string) => calls.filter((c) => c.method === method);

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView ??= () => {};
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  calls.length = 0;
  session.user.role = "ADMIN";
  Object.values(router).forEach((f) => f.mockReset());
  answers = {
    "GET payroll/access": access,
    "GET payroll/employees": { items: [owner] },
    "GET payroll/employees/1": detail,
    "GET payroll/runs/4": run,
    "GET payroll/runs": { items: [], pagination: { page: 1, page_size: 20, total_items: 0, total_pages: 0 } },
    "GET gl/posting-setup": setup,
    "GET users": [],
  };
});

describe("who may open it", () => {
  it("another role is told so, and nothing is asked from the server", () => {
    session.user.role = "WAREHOUSE";
    show(<EmployeesView />);
    expect(screen.getByText("Admins only")).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it("an admin without the right reads whom to ask", async () => {
    answers["GET payroll/access"] = { can_see_pay: false, can_claim: false, holders: ["boss", "nok"] };
    show(<PayRunsView />);
    expect(await screen.findByText("Ask boss, nok to allow you on the Users page.")).toBeInTheDocument();
    expect(calls.map((c) => c.path)).toEqual(["payroll/access"]);
  });

  it("while nobody has it, an admin takes the right and the page opens", async () => {
    answers["GET payroll/access"] = { can_see_pay: false, can_claim: true, holders: [] };
    answers["POST payroll/access/claim"] = () => (answers["GET payroll/access"] = access);
    show(<EmployeesView />);
    await userEvent.click(await screen.findByRole("button", { name: "Take the right to see pay" }));
    expect(await screen.findByText("ธร ทดสอบ")).toBeInTheDocument();
    expect(router.refresh).toHaveBeenCalled();
  });
});

describe("the register", () => {
  it("starts with the owner, and sends the first rate with them", async () => {
    answers["GET payroll/employees"] = { items: [] };
    answers["POST payroll/employees"] = detail;
    const user = userEvent.setup();
    show(<EmployeesView />);
    await screen.findByText(/Start with yourself/);
    await user.click(screen.getByRole("button", { name: "Add a person" }));
    const box = await screen.findByRole("dialog");
    expect(within(box).getByRole("combobox", { name: "Who they are" })).toHaveTextContent("Owner");

    await user.click(within(box).getByRole("button", { name: "Save" }));
    expect(within(box).getAllByText("Required")).toHaveLength(3);
    expect(sent("POST")).toEqual([]);

    await user.type(within(box).getByLabelText("First name"), "ธร");
    await user.type(within(box).getByLabelText("Last name"), "ทดสอบ");
    await user.type(within(box).getByLabelText("First day of work"), "01/12/2026");
    await user.type(within(box).getByLabelText("Monthly pay"), "30,000");
    await user.click(within(box).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/employees/1"));
    expect(sent("POST")[0].json).toMatchObject({ kind: "OWNER", first_name: "ธร", start_date: "2026-12-01", pay_basis: "MONTHLY", amount: "30000", national_id: null });
  });

  it("shows an ID number by its last digits, and says why a used rate can't be changed", async () => {
    show(<EmployeePage id={1} />);
    expect(await screen.findByText("x-xxxx-xxxxx-70-8")).toBeInTheDocument();
    expect(screen.queryByText(/1101700230708/)).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/^นายธร ทดสอบ$/); // the title is part of the name
    expect(screen.getByText("A confirmed pay run used it")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Correct" })).toBeNull();
  });

  it("a raise is a new rate; a refusal is shown in plain words", async () => {
    answers["POST payroll/employees/1/rates"] = () => {
      throw new ApiError({ status: 409, message: "A confirmed or paid pay run used the rate of this month; void it first, or start the new rate from a later month" });
    };
    const user = userEvent.setup();
    show(<EmployeePage id={1} />);
    await user.click(await screen.findByRole("button", { name: "New rate" }));
    const box = await screen.findByRole("dialog");
    await user.type(within(box).getByLabelText("Monthly pay"), "35000");
    await user.click(within(box).getByRole("button", { name: "Save" }));
    expect(await within(box).findByText(/Start the new one from a later month/)).toBeInTheDocument();
  });

  it("checks what is typed as the server does", () => {
    expect([amountOf("30,000.50"), amountOf("0"), amountOf("1.234"), amountOf("x")]).toEqual(["30000.50", null, null, null]);
    const base = { first_name: "a", last_name: "b", start_date: "2026-12-10", end_date: "2026-12-01", national_id: "1101700230709", bank_account_no: "12-3a", amount: "" };
    expect(employeeProblems(base as never, false)).toEqual({ end_date: "endBeforeStart", national_id: "badNationalId", bank_account_no: "badAccount" });
  });
});

describe("a pay run", () => {
  it("is made for everyone who can be paid; who can't be says why", async () => {
    answers["GET payroll/candidates"] = {
      period_month: "2026-12-01",
      items: [
        { employee_id: 1, employee_code: "E1", full_name: "ธร", kind: "OWNER", position: null, pay_basis: "MONTHLY", amount: "30000.00", problem: null, run_number: null },
        { employee_id: 2, employee_code: "E2", full_name: "นก", kind: "EMPLOYEE", position: null, pay_basis: "DAILY", amount: "450.00", problem: "STAFF_NOT_READY", run_number: null },
      ],
    };
    answers["POST payroll/runs"] = run;
    show(<PayRunsView />);
    await userEvent.click(await screen.findByRole("button", { name: "Start a pay run" }));
    expect(await screen.findByText(/Employees can't be paid yet/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /นก/ })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Create the pay run" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/payroll/4"));
    expect(sent("POST")[0].json).toMatchObject({ employee_ids: [1] });
  });

  it("a draft shows the owner's pay as drawings and confirms the total on screen", async () => {
    answers["POST payroll/runs/4/confirm"] = () => (answers["GET payroll/runs/4"] = { ...run, status: "CONFIRMED", run_number: "PAY-2026-0001", confirmed_at: "2026-12-30T09:00:00Z", confirmed_by: "owner" });
    show(<PayRunPage id={4} />);
    expect(await screen.findByRole("heading", { level: 1, name: "December 2026" })).toBeInTheDocument();
    expect(screen.getByText("Owner's drawings")).toBeInTheDocument();
    expect(screen.queryByText("Salaries and wages")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Confirm the amounts" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Confirm the amounts" }));
    expect(await screen.findByRole("button", { name: "Record the payment" })).toBeInTheDocument();
    expect(sent("POST")[0].json).toEqual({ expected_net_total: "30000.00" });
  });

  it("someone paid by the day needs their days first", async () => {
    answers["GET payroll/runs/4"] = { ...run, gross_total: "0.00", net_total: "0.00", drawings_total: "0.00", items: [{ ...item, pay_basis: "DAILY", rate: "450.00", days: "0.00", gross: "0.00", net: "0.00" }] };
    answers["PUT payroll/runs/4"] = run;
    show(<PayRunPage id={4} />);
    expect(await screen.findByText(/Enter the days worked/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirm the amounts" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Change people and days" }));
    const box = await screen.findByRole("dialog");
    await userEvent.click(within(box).getByRole("button", { name: "Save" }));
    expect(within(box).getByText("Enter 0 to 31 days")).toBeInTheDocument();
    await userEvent.type(within(box).getByLabelText("Days worked"), "24.5");
    await userEvent.click(within(box).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent("PUT")[0]?.json).toEqual({ items: [{ employee_id: 1, days: "24.5" }], notes: null }));
  });

  it("a paid run links to its entry; one the books wait for says so", async () => {
    answers["GET payroll/runs/4"] = { ...run, status: "PAID", run_number: "PAY-2026-0001", pay_date: "2026-12-30", method: "TRANSFER", ledger: { status: "POSTED", journal_entry_id: 77, entry_number: "JV-2026-0009" } };
    const { unmount } = show(<PayRunPage id={4} />);
    expect(await screen.findByRole("link", { name: "Open JV-2026-0009" })).toHaveAttribute("href", "/journal?open=77");
    unmount();
    answers["GET payroll/runs/4"] = { ...(answers["GET payroll/runs/4"] as object), ledger: { status: "WAITING", journal_entry_id: null, entry_number: null } };
    show(<PayRunPage id={4} />);
    expect(await screen.findByText(/Waiting to be booked/)).toBeInTheDocument();
  });

  it("records the payment with its day and method; a total that has changed is said so", async () => {
    answers["GET payroll/runs/4"] = { ...run, status: "CONFIRMED", run_number: "PAY-2026-0001" };
    answers["POST payroll/runs/4/pay"] = () => {
      throw new ApiError({ status: 409, message: "The total has changed since this page was opened; check it again" });
    };
    show(<PayRunPage id={4} />);
    await userEvent.click(await screen.findByRole("button", { name: "Record the payment" }));
    const box = await screen.findByRole("dialog");
    await userEvent.type(within(box).getByLabelText(/Reference/), " KB-1 ");
    await userEvent.click(within(box).getByRole("button", { name: "Record the payment" }));
    expect(await within(box).findByText(/The total has changed since this page was opened\. Check it again/)).toBeInTheDocument();
    expect(sent("POST")[0].json).toMatchObject({ method: "TRANSFER", reference: "KB-1", expected_net_total: "30000.00", pay_date: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) });
  });
});
