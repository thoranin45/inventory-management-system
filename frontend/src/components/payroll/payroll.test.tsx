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
import { PayrollFilingsView } from "./filings-view";
import { PayrollRatesView } from "./rates-view";

const access = { can_see_pay: true, can_claim: false, holders: ["owner"] };
const rate = { id: 5, effective_from: "2026-12-01", pay_basis: "MONTHLY", amount: "30000.00" };
const owner = {
  id: 1, employee_code: "EMP-2026-0001", kind: "OWNER", full_name: "ธร ทดสอบ", nickname: null, position: "เจ้าของร้าน", start_date: "2026-12-01",
  end_date: null, is_active: true, current_rate: rate,
};
const detail = {
  ...owner, full_name: "นายธร ทดสอบ", title: "นาย", first_name: "ธร", last_name: "ทดสอบ", national_id: "1101700230708", phone: null, address: null, address_parts: null, bank_name: null, bank_account_no: null,
  user_id: null, username: null, sso_insured: false, tax_allowances: {}, notes: null, rates: [{ ...rate, can_remove: false, can_correct: false }], can_delete: false, kind_locked: true, payments: [],
};
const item = {
  id: 9, line_no: 1, employee_id: 1, employee_code: "EMP-2026-0001", full_name: "ธร ทดสอบ", position: null, bank_name: null, bank_account_no: null, kind: "OWNER",
  pay_basis: "MONTHLY", rate: "30000.00", days: null, base_pay: "30000.00", extras: [], gross: "30000.00", sso_wage: "0.00", sso_employee: "0.00",
  sso_employer: "0.00", tax: "0.00", tax_special: "0.00", other_deductions: "0.00", net: "30000.00", working: null,
};
const run = {
  id: 4, run_number: null, status: "DRAFT", period_month: "2026-12-01", headcount: 1, gross_total: "30000.00", net_total: "30000.00", planned_pay_date: "2026-12-31", pay_date: null, method: null,
  created_at: "2026-12-30T08:00:00Z", reference: null, notes: null, void_reason: null, created_by: "owner", confirmed_at: null, confirmed_by: null, paid_at: null,
  paid_by: null, voided_at: null, voided_by: null, ledger: null, rates_unchecked: false, sso_employee_total: "0.00", tax_total: "0.00", other_total: "0.00", entry_total: "30000.00",
  entry_lines: [{ role: "OWNER_DRAWINGS", debit: "30000.00", credit: "0.00" }, { role: "BANK_TRANSFER", debit: "0.00", credit: "30000.00" }], items: [item],
};
const overtime = { kind: "OVERTIME", label: null, hours: "4.00", multiplier: "1.5", amount: "750.00" };
const nok = {
  ...item, id: 10, line_no: 2, employee_id: 2, employee_code: "EMP-2026-0002", full_name: "นก ทดสอบ", kind: "EMPLOYEE", extras: [overtime], gross: "30750.00",
  sso_wage: "17500.00", sso_employee: "875.00", sso_employer: "875.00", tax: "301.00", tax_special: "37.50", net: "29574.00",
  working: {
    tax_year: 2026, pays: 12, settle: false, regular: "30000.00", special: "750.00", allowances: "60000.00", sso_year: "10500.00", tax_regular: "263.50",
    year: { income: "360000.00", expenses: "100000.00", less: "70500.00", net: "189500.00", tax: "1975.00" },
    before: { income: "0.00", special: "0.00", sso: "0.00", tax: "0.00", tax_special: "0.00" }, sso_from: "2026-01-01", sso_rate: "5.00", tax_from: "2026-01-01",
  },
};
const staffRun = {
  ...run, headcount: 2, gross_total: "60750.00", net_total: "59574.00", sso_employee_total: "875.00", tax_total: "301.00", entry_total: "61625.00", items: [item, nok],
  entry_lines: [
    { role: "OWNER_DRAWINGS", debit: "30000.00", credit: "0.00" }, { role: "WAGES", debit: "30750.00", credit: "0.00" }, { role: "WAGES_SSO_COST", debit: "875.00", credit: "0.00" },
    { role: "SSO_PAYABLE", debit: "0.00", credit: "1750.00" }, { role: "WAGES_TAX_PAYABLE", debit: "0.00", credit: "301.00" }, { role: "BANK_TRANSFER", debit: "0.00", credit: "59574.00" },
  ],
};
const sso = { id: 1, kind: "SSO", effective_from: "2026-01-01", data: { rate: "5.00", min_base: "1650.00", max_base: "17500.00" }, source: "news", checked_by_name: null, checked_at: null };
const tax = {
  id: 2, kind: "TAX", effective_from: "2026-01-01", source: null, checked_by_name: "Somying", checked_at: "2026-12-30T09:00:00Z",
  data: { expense_percent: "50.00", expense_max: "100000.00", personal: "60000.00", spouse: "60000.00", child: "30000.00", child_double: "60000.00", parent: "30000.00", disabled: "60000.00",
    brackets: [{ over: "0.00", percent: "0.00" }, { over: "150000.00", percent: "5.00" }] },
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
    const base = { first_name: "a", last_name: "b", start_date: "2026-12-10", end_date: "2026-12-01", national_id: "1101700230709", bank_account_no: "12-3a", amount: "", address: { postal_code: "๑๐๒๖" } };
    expect(employeeProblems(base as never, false)).toEqual({ end_date: "endBeforeStart", national_id: "badNationalId", bank_account_no: "badAccount", address: "badPostalCode" });
  });
});

describe("a pay run", () => {
  it("is made for everyone who can be paid; who can't be says why", async () => {
    answers["GET payroll/candidates"] = {
      period_month: "2026-12-01",
      items: [
        { employee_id: 1, employee_code: "E1", full_name: "ธร", kind: "OWNER", position: null, pay_basis: "MONTHLY", amount: "30000.00", problem: null, run_number: null },
        { employee_id: 2, employee_code: "E2", full_name: "นก", kind: "EMPLOYEE", position: null, pay_basis: "DAILY", amount: "450.00", problem: "NO_RATE", run_number: null },
      ],
    };
    answers["POST payroll/runs"] = run;
    show(<PayRunsView />);
    await userEvent.click(await screen.findByRole("button", { name: "Start a pay run" }));
    expect(await screen.findByText(/No pay rate for this month/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /นก/ })).toBeDisabled();
    // With nobody chosen the button waits; it doesn't say that it is saving.
    await userEvent.click(screen.getByRole("checkbox", { name: /ธร/ }));
    expect(screen.getByRole("button", { name: "Create the pay run" })).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox", { name: /ธร/ }));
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
    answers["GET payroll/runs/4"] = { ...run, gross_total: "0.00", net_total: "0.00", items: [{ ...item, pay_basis: "DAILY", rate: "450.00", days: "0.00", gross: "0.00", net: "0.00" }] };
    answers["PUT payroll/runs/4"] = run;
    show(<PayRunPage id={4} />);
    expect(await screen.findByText(/Enter the days worked/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirm the amounts" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Change people, days and dates" }));
    const box = await screen.findByRole("dialog");
    await userEvent.click(within(box).getByRole("button", { name: "Save" }));
    expect(within(box).getByText("Enter 0 to 31 days")).toBeInTheDocument();
    await userEvent.type(within(box).getByLabelText("Days worked"), "24.5");
    await userEvent.click(within(box).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent("PUT")[0]?.json).toEqual({ items: [{ employee_id: 1, days: "24.5", extras: [] }], planned_pay_date: "2026-12-31", notes: null }));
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

  it("rates nobody has checked hold it back, and the way to them is the next step", async () => {
    answers["GET payroll/runs/4"] = { ...staffRun, rates_unchecked: true };
    show(<PayRunPage id={4} />);
    expect(await screen.findByRole("link", { name: "Check the rates" })).toHaveAttribute("href", "/payroll/rates");
    expect(screen.queryByRole("button", { name: "Confirm the amounts" })).toBeNull();
  });

  it("with employees it shows what is withheld, what is owed, and how the tax came about", async () => {
    answers["GET payroll/runs/4"] = staffRun;
    show(<PayRunPage id={4} />);
    const people = (await screen.findAllByRole("table"))[0];
    const row = within(people).getByRole("row", { name: /นก ทดสอบ/ });
    expect(row).toHaveTextContent(/Overtime 4 h × 1\.5 \+฿750\.00/);
    expect(row).toHaveTextContent(/฿875\.00฿301\.00How฿0\.00฿29,574\.00/);
    expect(screen.getAllByText("฿61,625.00")).toHaveLength(2); // both sides of the entry
    expect(within(people).queryByRole("button", { name: "Edit the pay of ธร ทดสอบ" })).toBeNull(); // the owner has no extras
    await userEvent.click(within(row).getByRole("button", { name: "How the tax of นก ทดสอบ was worked out" }));
    const box = await screen.findByRole("dialog");
    expect(within(box).getByText("Regular income ฿30,000.00 × 12 pays").parentElement).toHaveTextContent("360,000.00");
    expect(within(box).getByText("Divided by 12 pays").parentElement).toHaveTextContent("263.50");
    expect(within(box).getByText("Withheld this time").parentElement).toHaveTextContent("301.00");
  });

  it("one person's overtime and deductions are saved with everyone else unchanged", async () => {
    answers["GET payroll/runs/4"] = { ...staffRun, items: [item, nok, { ...nok, id: 11, employee_id: 3, full_name: "เอก ทดสอบ" }] };
    answers["PUT payroll/runs/4"] = staffRun;
    const user = userEvent.setup();
    show(<PayRunPage id={4} />);
    await user.click(await screen.findByRole("button", { name: "Edit the pay of นก ทดสอบ" }));
    const box = await screen.findByRole("dialog");
    expect(within(box).getByLabelText("Hours")).toHaveValue("4");
    await user.clear(within(box).getByLabelText("Hours"));
    await user.click(within(box).getByRole("button", { name: "Save" }));
    expect(within(box).getByText("Enter more than 0 and up to 400 hours")).toBeInTheDocument();
    await user.type(within(box).getByLabelText("Hours"), "6");
    await user.click(within(box).getByRole("button", { name: "Add a line" }));
    await user.click(within(box).getAllByRole("combobox", { name: "Kind" })[1]);
    await user.click(await screen.findByRole("option", { name: "Other deduction" }));
    await user.type(within(box).getByLabelText("Amount"), "1,000");
    await user.type(within(box).getByLabelText("Details"), "กยศ.");
    await user.click(within(box).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent("PUT")).toHaveLength(1));
    expect(sent("PUT")[0].json).toEqual({
      items: [
        { employee_id: 1, days: null, extras: [] },
        { employee_id: 2, days: null, extras: [{ kind: "OVERTIME", label: null, hours: "6", multiplier: "1.5" }, { kind: "DEDUCTION", label: "กยศ.", amount: "1000" }] },
        { employee_id: 3, days: null, extras: [{ kind: "OVERTIME", label: null, hours: "4.00", multiplier: "1.5" }] },
      ],
      planned_pay_date: "2026-12-31", notes: null,
    });
  });
});

describe("what an employee told the shop for tax", () => {
  const staff = { ...detail, kind: "EMPLOYEE", sso_insured: true, tax_allowances: { children: 2, other_amount: "9000.00" }, kind_locked: false };

  it("is on their page and goes along when it changes", async () => {
    answers["GET payroll/employees/1"] = staff;
    answers["PUT payroll/employees/1"] = staff;
    const user = userEvent.setup();
    show(<EmployeePage id={1} />);
    expect(await screen.findByText(/^Children 2, Other allowances/)).toHaveTextContent("9,000.00");
    await user.click(screen.getByRole("button", { name: "Edit details" }));
    const box = await screen.findByRole("dialog");
    await user.type(within(box).getByLabelText("Spouse without income"), "2");
    await user.click(within(box).getByRole("button", { name: "Save" }));
    expect(within(box).getByText("Enter 0 to 1 people")).toBeInTheDocument();
    await user.clear(within(box).getByLabelText("Spouse without income"));
    await user.type(within(box).getByLabelText("Spouse without income"), "1");
    await user.click(within(box).getByRole("checkbox", { name: /Insured under section 33/ }));
    await user.click(within(box).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent("PUT")[0]?.json).toMatchObject({ sso_insured: false, tax_allowances: { spouse: 1, children: 2, other_amount: "9000.00" } }));
  });

  it("is not asked about the owner", async () => {
    show(<EmployeePage id={1} />);
    await userEvent.click(await screen.findByRole("button", { name: "Edit details" }));
    expect(within(await screen.findByRole("dialog")).queryByText("Insured under section 33")).toBeNull();
    expect(screen.queryByText("Section 33")).toBeNull();
  });
});

describe("the rates", () => {
  const part = (name: string) => within(screen.getByRole("region", { name }));

  it("say what is in use and who checked it, and record a check by name", async () => {
    answers["GET payroll/rules"] = { items: [sso, { ...sso, id: 3, effective_from: "2099-01-01" }, tax] };
    answers["POST payroll/rules/1/check"] = { items: [{ ...sso, checked_by_name: "Somying", checked_at: "2026-12-30T09:00:00Z" }, tax] };
    show(<PayrollRatesView />);
    expect(await screen.findByText(/^Checked by Somying on/)).toBeInTheDocument();
    expect(screen.getAllByText("In use")).toHaveLength(2); // one of each kind, not the one that starts later
    expect(part("Social security").getAllByText("฿875.00")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Remove: Social security January 2026" })).toBeNull(); // the first can't be removed
    expect(screen.getByRole("button", { name: "Remove: Social security January 2099" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Record the check: Social security January 2026" }));
    const box = await screen.findByRole("dialog");
    await userEvent.click(within(box).getByRole("button", { name: "Record the check" }));
    expect(within(box).getByText("Required")).toBeInTheDocument();
    await userEvent.type(within(box).getByLabelText("Checked by"), " Somying ");
    await userEvent.click(within(box).getByRole("button", { name: "Record the check" }));
    await waitFor(() => expect(sent("POST")[0]?.json).toEqual({ checked_by_name: "Somying" }));
  });

  it("new tax rates start as a copy of those in use, and their steps have to rise", async () => {
    answers["GET payroll/rules"] = { items: [sso, tax] };
    answers["POST payroll/rules"] = { items: [sso, tax] };
    const user = userEvent.setup();
    show(<PayrollRatesView />);
    await user.click(await screen.findByRole("button", { name: "Add new rates: Withholding tax" }));
    const box = await screen.findByRole("dialog");
    expect(within(box).getByLabelText("Personal allowance")).toHaveValue("60000");
    await user.click(within(box).getByRole("button", { name: "Add a line" }));
    await user.type(within(box).getByLabelText("Step 3: Net income over"), "100,000");
    await user.type(within(box).getByLabelText("Step 3: Rate (%)"), "10");
    await user.click(within(box).getByRole("button", { name: "Save" }));
    expect(within(box).getByText(/each one above the one before/)).toBeInTheDocument();
    await user.clear(within(box).getByLabelText("Step 3: Net income over"));
    await user.type(within(box).getByLabelText("Step 3: Net income over"), "300,000");
    await user.click(within(box).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent("POST")).toHaveLength(1));
    expect(sent("POST")[0].json).toMatchObject({
      kind: "TAX", source: null, effective_from: expect.stringMatching(/-01$/),
      tax: { personal: "60000", expense_percent: "50", brackets: [{ over: "0", percent: "0" }, { over: "150000", percent: "5" }, { over: "300000", percent: "10" }] },
    });
  });
});

const october = {
  form: "PND1", period: "2026-10-01", employee_id: null, due_on: "2026-11-09", over: true, state: "LATE", headcount: 1, income_total: "35000.00", amount_total: "414.58",
  problems: [], filing: null,
  lines: [{ employee_id: 2, employee_code: "EMP-2026-0002", full_name: "นก ทดสอบ", paid_on: "2026-10-30", income: "35000.00", tax: "414.58", sso_employee: "875.00", sso_employer: "875.00" }],
};
const whole = { ...october, form: "PND1A", period: "2026-01-01", due_on: "2027-03-01", over: false, state: "RUNNING", problems: [{ code: "ADDRESS", employee_id: 2, name: "นก ทดสอบ" }] };
const certificate = { ...october, form: "CERT", period: "2026-01-01", employee_id: 2, due_on: "2027-02-15", over: false, state: "RUNNING" };
const filings = (...items: unknown[]) => ({ year: 2026, today: "2026-12-30", items });

describe("the forms for the tax and social security offices", () => {
  const open = async (name: string) => {
    await userEvent.click((await screen.findAllByRole("button", { name }))[0]); // the phone's list and the table
    return screen.findByRole("dialog");
  };

  it("records that one was sent in, with the total that was on screen", async () => {
    answers["GET payroll/filings"] = filings(october, whole, certificate);
    const sentIn = { ...october, state: "SENT", filing: { id: 7, submitted_on: "2026-12-30", reference: "RD-1", income_total: "35000.00", amount_total: "414.58" } };
    answers["POST payroll/filings"] = () => (answers["GET payroll/filings"] = filings(sentIn, whole, certificate));
    show(<PayrollFilingsView />);
    expect(await screen.findAllByText("Past due")).toHaveLength(2);
    const box = await open("Open: PND 1 October 2026");
    expect(within(box).getByRole("cell", { name: "นก ทดสอบ" })).toBeInTheDocument();
    await userEvent.type(within(box).getByLabelText("Reference (if any)"), "RD-1");
    await userEvent.click(within(box).getByRole("button", { name: "Record as sent in" }));
    expect(await screen.findAllByText("Sent in")).toHaveLength(2);
    expect(sent("POST")[0].json).toMatchObject({ form: "PND1", period: "2026-10-01", employee_id: null, reference: "RD-1", expected_total: "414.58" });
  });

  it("says what is missing and where to add it; the file waits, and so does recording it", async () => {
    answers["GET payroll/filings"] = filings(whole, certificate);
    show(<PayrollFilingsView />);
    const box = await open("Open: PND 1 Kor 2026");
    expect(within(box).getByRole("link", { name: /นก ทดสอบ: Complete the address/ })).toHaveAttribute("href", "/employees/2");
    expect(within(box).getByRole("button", { name: "Download the file" })).toBeDisabled();
    expect(within(box).queryByRole("button", { name: "Record as sent in" })).not.toBeInTheDocument();
  });

  it("a form whose pay was voided shows what was sent in, and can be taken back", async () => {
    answers["GET payroll/filings"] = filings({
      ...october, state: "CHANGED", due_on: null, headcount: 0, income_total: "0.00", amount_total: "0.00", lines: [],
      filing: { id: 7, submitted_on: "2026-11-05", reference: null, income_total: "35000.00", amount_total: "414.58" },
    });
    answers["DELETE payroll/filings/7"] = () => (answers["GET payroll/filings"] = filings());
    show(<PayrollFilingsView />);
    const box = await open("Open: PND 1 October 2026");
    expect(within(box).getByText(/35,000\.00 and .*414\.58/)).toBeInTheDocument();
    await userEvent.click(within(box).getByRole("button", { name: "Take this back" }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Take it back?" })).getByRole("button", { name: "Take this back" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(sent("DELETE")).toHaveLength(1);
  });
});
