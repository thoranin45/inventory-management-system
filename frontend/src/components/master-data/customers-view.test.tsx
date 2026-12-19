import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const session = vi.hoisted(() => ({ role: "admin" }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: session }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/customers",
  useSearchParams: () => new URLSearchParams(""),
}));

const row: {
  id: number;
  customer_name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  tax_id: string | null;
  branch_code: string | null;
  billing_address: string | null;
  credit_term_days: number | null;
} = {
  id: 7,
  customer_name: "Acme",
  phone: null,
  email: null,
  address: "1 Road",
  tax_id: "0105536092641",
  branch_code: "00001",
  billing_address: "Billing St",
  credit_term_days: 30,
};
const createMut = { mutateAsync: vi.fn(), isPending: false };
const updateMut = { mutateAsync: vi.fn(), isPending: false };
const listResult = {
  data: { items: [row], pagination: { page: 1, page_size: 20, total_items: 1, total_pages: 1 } },
  isLoading: false,
  isFetching: false,
  isError: false,
  error: undefined,
  refetch: vi.fn(),
};
vi.mock("@/lib/query/master-data", () => ({
  useCustomers: () => listResult,
  useCreateCustomer: () => createMut,
  useUpdateCustomer: () => updateMut,
  useDeleteCustomer: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

// UI pack 3: what each customer owes today (AR aging) and the company default credit term
let agingRows: { customer_id: number; total: string }[] = [];
vi.mock("@/lib/query/payments", () => ({
  useArAging: () => ({ data: { as_of: "2026-12-11", buckets: [], rows: agingRows, totals: {} } }),
}));
vi.mock("@/lib/query/company-profile", () => ({ useCompanyProfile: () => ({ data: { default_credit_days: 45 } }) }));
// I2: the LINE link has its own tests (integrations/line-document.test.tsx); here only where it sits.
vi.mock("@/components/integrations/customer-line", () => ({
  CustomerLinePanel: ({ customerId }: { customerId: number }) => <section aria-label="LINE">customer {customerId}</section>,
}));

import { CustomersView } from "./customers-view";

beforeEach(() => {
  session.role = "admin";
  agingRows = [];
  listResult.data.items = [row];
  createMut.mutateAsync.mockReset().mockResolvedValue(row);
  updateMut.mutateAsync.mockReset().mockResolvedValue(row);
});

describe("CustomersView tax fields (F0b)", () => {
  it("shows the tax ID grouped in the list", () => {
    render(<CustomersView />);
    expect(screen.getAllByText("0-1055-36092-64-1").length).toBeGreaterThan(0);
  });

  it("creates a customer with cleaned tax data", async () => {
    render(<CustomersView />);
    await userEvent.click(screen.getByRole("button", { name: /new customer/i }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText(/customer name/i), "Beta");
    await userEvent.type(within(dialog).getByLabelText(/^Tax ID/), "๐-๑๐๕๕-๓๖๐๙๒-๖๔-๑");
    await userEvent.type(within(dialog).getByLabelText(/^Branch code/), "00000");
    await userEvent.type(within(dialog).getByLabelText(/^Credit term \(days\)/), "45");
    await userEvent.click(within(dialog).getByRole("button", { name: /create customer/i }));
    await waitFor(() =>
      expect(createMut.mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          customer_name: "Beta",
          tax_id: "0105536092641",
          branch_code: "00000",
          address_parts: null,
          billing_address_parts: null,
          credit_term_days: 45,
        }),
      ),
    );
  });

  it("clearing the tax fields on edit sends null so the backend clears them", async () => {
    render(<CustomersView />);
    await userEvent.click(screen.getAllByRole("button", { name: "Actions for Acme" })[0]);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText(/^Tax ID/)).toHaveValue("0105536092641");
    expect(within(dialog).getByLabelText(/^Credit term \(days\)/)).toHaveValue("30");
    for (const label of ["Tax ID", "Branch code", "Credit term (days)"]) {
      await userEvent.clear(within(dialog).getByLabelText(new RegExp(`^${label.replace(/[()]/g, "\\$&")}`)));
    }
    // UI pack 3b/3c: the old one-line billing address shows whole in "More details".
    const billing = within(dialog).getByRole("group", { name: /^Billing address/ });
    expect(within(billing).getByLabelText(/^More details/)).toHaveValue("Billing St");
    await userEvent.clear(within(billing).getByLabelText(/^More details/));
    await userEvent.click(within(dialog).getByRole("button", { name: /save changes/i }));
    await waitFor(() =>
      expect(updateMut.mutateAsync).toHaveBeenCalledWith({
        id: 7,
        patch: expect.objectContaining({
          tax_id: null,
          branch_code: null,
          billing_address_parts: null,
          credit_term_days: null,
          // the untouched address keeps its text, now sent as parts
          address_parts: {
            house_no: null, building: null, floor: null, room: null, moo: null, soi: null, road: null,
            line: "1 Road", subdistrict: null, district: null, province: null, postal_code: null,
          },
        }),
      }),
    );
  });

  it("refuses a bad credit term and a bad tax ID", async () => {
    render(<CustomersView />);
    await userEvent.click(screen.getByRole("button", { name: /new customer/i }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText(/customer name/i), "Gamma");
    await userEvent.type(within(dialog).getByLabelText(/^Tax ID/), "1234567890123");
    await userEvent.type(within(dialog).getByLabelText(/^Credit term \(days\)/), "400");
    await userEvent.click(within(dialog).getByRole("button", { name: /create customer/i }));
    expect(await within(dialog).findByText("Enter a valid 13-digit Thai tax ID")).toBeInTheDocument();
    expect(within(dialog).getByText("Credit term must be a whole number of days from 0 to 365")).toBeInTheDocument();
    expect(createMut.mutateAsync).not.toHaveBeenCalled();
  });
});

describe("CustomersView — UI pack 3 table", () => {
  it("shows contact, credit term and what each customer owes today, with a quiet ⋯ menu", () => {
    listResult.data.items = [
      row,
      { ...row, id: 8, customer_name: "Green Leaf Café", phone: "089-000-1122", email: "owner@greenleaf.example.com", credit_term_days: null, tax_id: null },
    ];
    agingRows = [{ customer_id: 7, total: "4681.63" }];
    render(<CustomersView />);
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers).toEqual(["Customer", "Contact", "Credit term", "Outstanding", "Address", ""]);
    const rowOf = (name: string) => screen.getAllByText(name).map((n) => n.closest("tr")).find(Boolean)!;
    expect(within(rowOf("Acme")).getByText("30 days")).toBeInTheDocument();
    expect(within(rowOf("Acme")).getByText("฿4,681.63")).toBeInTheDocument();
    // no own term: the company default, marked as such
    expect(within(rowOf("Green Leaf Café")).getByText("45 days")).toBeInTheDocument();
    expect(within(rowOf("Green Leaf Café")).getByText("(default)")).toBeInTheDocument();
    expect(within(rowOf("Green Leaf Café")).getByText("GL")).toBeInTheDocument();
    // nothing owed: a dash, not ฿0.00
    expect(within(rowOf("Green Leaf Café")).queryByText(/฿/)).toBeNull();
    // no red delete icon on every row: one ⋯ menu instead
    expect(screen.queryByRole("button", { name: /^delete /i })).toBeNull();
    expect(within(rowOf("Acme")).getByRole("button", { name: "Actions for Acme" })).toBeInTheDocument();
  });

  it("I2: marks customers who linked LINE", () => {
    listResult.data.items = [
      { ...row, line_status: "LINKED" } as typeof row,
      { ...row, id: 8, customer_name: "Green Leaf Café", line_status: "BLOCKED" } as typeof row,
    ];
    render(<CustomersView />);
    const rowOf = (name: string) => screen.getAllByText(name).map((n) => n.closest("tr")).find(Boolean)!;
    expect(within(rowOf("Acme")).getByText("LINE", { selector: "span" })).toBeInTheDocument();
    expect(within(rowOf("Green Leaf Café")).queryByText("LINE", { selector: "span" })).toBeNull();
  });
});

describe("CustomersView — C1 individual customers", () => {
  it("a person: no branch code, a PDPA notice, saved with LINE and Facebook", async () => {
    render(<CustomersView />);
    await userEvent.click(screen.getByRole("button", { name: /new customer/i }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("radio", { name: /^Company/ })).toBeChecked();
    expect(within(dialog).getByLabelText(/^Branch code/)).toBeInTheDocument();
    expect(within(dialog).queryByText("Personal data (PDPA)")).toBeNull();

    await userEvent.click(within(dialog).getByRole("radio", { name: /^Individual/ }));
    expect(within(dialog).queryByLabelText(/^Branch code/)).toBeNull();
    expect(within(dialog).getByText("Personal data (PDPA)")).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText(/customer name/i), "Somying");
    await userEvent.type(within(dialog).getByLabelText(/^LINE ID/), " somying.shop ");
    await userEvent.type(within(dialog).getByLabelText(/^Facebook/), "Somying Jaidee");
    await userEvent.click(within(dialog).getByRole("button", { name: /create customer/i }));
    await waitFor(() =>
      expect(createMut.mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          customer_name: "Somying",
          customer_type: "INDIVIDUAL",
          branch_code: null,
          line_id: "somying.shop",
          facebook: "Somying Jaidee",
        }),
      ),
    );
  });

  it("turning a company into a person drops the branch code it had", async () => {
    render(<CustomersView />);
    await userEvent.click(screen.getAllByRole("button", { name: "Actions for Acme" })[0]);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText(/^Branch code/)).toHaveValue("00001");
    expect(within(dialog).getByRole("region", { name: "LINE" })).toHaveTextContent("customer 7"); // I2
    await userEvent.click(within(dialog).getByRole("radio", { name: /^Individual/ }));
    await userEvent.click(within(dialog).getByRole("button", { name: /save changes/i }));
    await waitFor(() =>
      expect(updateMut.mutateAsync).toHaveBeenCalledWith({
        id: 7,
        patch: expect.objectContaining({ customer_type: "INDIVIDUAL", branch_code: null }),
      }),
    );
  });

  it("warehouse staff see that a person's details are hidden", () => {
    session.role = "warehouse";
    listResult.data.items = [
      {
        ...row,
        id: 9,
        customer_name: "Somying",
        phone: null,
        address: null,
        tax_id: null,
        branch_code: null,
        billing_address: null,
        customer_type: "INDIVIDUAL",
        personal_data_hidden: true,
      } as typeof row,
    ];
    render(<CustomersView />);
    const rowEl = screen.getAllByText("Somying").map((n) => n.closest("tr")).find(Boolean)!;
    expect(within(rowEl).getByText("Personal details hidden")).toBeInTheDocument();
    expect(within(rowEl).getByText("Individual")).toBeInTheDocument();
  });
});
