import * as React from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/errors";
import type { HistoryEvent, LinkedDocument } from "@/lib/api/schemas/document-trail";
import { arriveAt, followTrail, resetTrail, startTrail } from "@/lib/doc-trail";

const push = vi.fn();
const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace }) }));
const me = { role: "ADMIN" };
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: me }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
let links: LinkedDocument[] = [];
let history: HistoryEvent[] = [];
let trailLoading = false;
vi.mock("@/lib/query/document-trail", () => ({
  useDocumentTrail: () => ({ data: trailLoading ? undefined : { links, history }, isLoading: trailLoading, isError: false }),
  useAddNote: () => ({ mutate: vi.fn(), isPending: false }),
}));
// sending has its own suites: here only which document it is for
vi.mock("@/components/integrations/document-email", () => ({
  EmailDocument: ({ kind, docId, open }: { kind: string; docId: number; open: boolean }) => (open ? <div data-testid="email">{`${kind} ${docId}`}</div> : null),
}));
vi.mock("@/components/integrations/line-document", () => ({
  LineDocument: ({ kind, docId, open }: { kind: string; docId: number; open: boolean }) => (open ? <div data-testid="line">{`${kind} ${docId}`}</div> : null),
}));
vi.mock("@/components/documents/doc-preview", async (original) => ({
  ...(await original<typeof import("@/components/documents/doc-preview")>()),
  DocPreview: () => null,
}));

import { FinanceDocument, FinancePage, useAdminId, useLeave } from "./finance-page";
import { OpenDocument } from "./frame";
import type { Step } from "./status-line";

const STEPS: Step[] = [
  { key: "draft", statuses: ["DRAFT"], label: "status.DRAFT" },
  { key: "issued", statuses: ["ISSUED"], label: "status.ISSUED" },
  { key: "paid", statuses: ["PAID"], label: "docPage.stepPaid" },
];
const INVOICE = { kind: "INVOICE", id: 5, number: "INV-2026-0005" } as const;
const event = (over: Partial<HistoryEvent>): HistoryEvent => ({
  id: 1, at: "2026-12-18T02:11:00Z", username: "mae", action: "CREATE_INVOICE", document: null, from_status: null, to_status: null, detail: "", receipt_number: null, goods: [], ...over,
});
const RECEIVED = event({ id: 3, username: "nok", at: "2026-12-20T03:00:00Z", action: "CREATE_RECEIPT", document: { kind: "PAYMENT_RECEIPT", id: 9, number: "RC-2026-0009" } });
const ISSUED = event({ id: 2, action: "ISSUE_INVOICE", from_status: "DRAFT", to_status: "ISSUED" });

const show = (over: Partial<React.ComponentProps<typeof FinancePage>> = {}) =>
  render(
    <FinancePage stop={INVOICE} status="ISSUED" badge={null} party="Acme Foods" total={{ label: "Total", value: "฿700.00" }} docs={[]} steps={STEPS} next="Do this" {...over}>
      <p>lines</p>
    </FinancePage>,
  );
const steps = () => within(screen.getByRole("list", { name: "Status of the document" })).getAllByRole("listitem");

beforeEach(() => {
  me.role = "ADMIN";
  links = [];
  history = [];
  trailLoading = false;
  push.mockReset();
  replace.mockReset();
  resetTrail();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/invoices?q=mae");
});

describe("FinancePage", () => {
  it("the last step of a paid invoice says who took the money", () => {
    history = [RECEIVED, ISSUED, event({})];
    show({ at: "PAID" });
    expect(steps().map((s) => s.textContent)).toEqual([
      expect.stringMatching(/^Draft Done mae · /),
      expect.stringMatching(/^Issued Done mae · /),
      expect.stringMatching(/^Paid in full Done nok · /),
    ]);
  });

  it("the last step of a paid bill says who paid the supplier", () => {
    const paid = { username: "nok", at: "2026-12-20T03:00:00Z", action: "CREATE_PAYMENT_VOUCHER", document: { kind: "PAYMENT_VOUCHER", id: 9, number: "PV-2026-0009" } } as const;
    history = [event({ id: 3, ...paid }), event({ id: 2, action: "ISSUE_SUPPLIER_BILL", from_status: "DRAFT", to_status: "ISSUED" })];
    show({ stop: { kind: "SUPPLIER_BILL", id: 5, number: "BL-2026-0005" }, at: "PAID" });
    expect(steps()[2]).toHaveTextContent(/^Paid in full Done nok · /);
  });

  it("while it is still owed, a receipt does not reach the last step", () => {
    history = [RECEIVED, ISSUED, event({})];
    show();
    expect(steps()[1]).toHaveAttribute("aria-current", "step");
    expect(steps()[2]).toHaveTextContent(/^Paid in full$/);
  });

  it("without steps it says who made it, and when", () => {
    history = [event({ id: 4, username: "nok", action: "ADD_NOTE", detail: "ok" }), event({ username: "mae", action: "CREATE_RECEIPT" })];
    show({ steps: undefined });
    expect(screen.queryByRole("list", { name: "Status of the document" })).toBeNull();
    expect(within(screen.getByRole("region", { name: "Status of the document" })).getByText(/^mae · /)).toBeInTheDocument();
  });

  it("leads to the documents it belongs with", () => {
    links = [{ kind: "SALES_ORDER", id: 63, number: "SO-000063", status: "SHIPPED", amount: "700.00", balance: null, payment_status: null, is_overdue: false, due_date: null }];
    show();
    const link = within(screen.getByRole("region", { name: "Linked documents" })).getByRole("link");
    expect(link).toHaveAttribute("href", "/sales/63");
    expect(link).toHaveTextContent(/Sales orderSO-000063Shipped/);
  });

  it("a purchase order it belongs with says how much of it has arrived", () => {
    links = [{ kind: "PURCHASE_ORDER", id: 7, number: "PO-000007", status: "PARTIALLY_RECEIVED", amount: "535.00", balance: null, payment_status: null, is_overdue: false, due_date: null }];
    show({ stop: { kind: "SUPPLIER_BILL", id: 5, number: "BL-2026-0005" } });
    const link = within(screen.getByRole("region", { name: "Linked documents" })).getByRole("link");
    expect(link).toHaveAttribute("href", "/purchase-orders/7");
    expect(link).toHaveTextContent(/PO-000007Partially received/);
  });

  it("an issued one can be sent; what can't be undone comes last", async () => {
    const icon = () => null;
    show({ menu: [{ label: "First", icon, onSelect: vi.fn() }], danger: [{ label: "Void", icon, onSelect: vi.fn(), danger: true }] });
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["First", "Email", "LINE", "Void"]);
    await userEvent.click(screen.getByRole("menuitem", { name: "Email" }));
    expect(screen.getByTestId("email")).toHaveTextContent("invoice 5");
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "LINE" }));
    expect(screen.getByTestId("line")).toHaveTextContent("invoice 5");
  });

  it("a supplier's bill is theirs: it is never sent", () => {
    show({ stop: { kind: "SUPPLIER_BILL", id: 5, number: "BL-2026-0005" } });
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
  });

  it("a draft can't be sent", () => {
    show({ status: "DRAFT" });
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
  });
});

describe("FinanceDocument", () => {
  const asked = vi.fn();
  function Page() {
    asked(useAdminId(5));
    return (
      <FinanceDocument kind="INVOICE" id={5} query={{ data: "it", isError: false, error: null, refetch: vi.fn() }}>
        {(d) => <p>{`document ${d}`}</p>}
      </FinanceDocument>
    );
  }

  it("is for admins: for anybody else nothing is asked of the server", () => {
    me.role = "WAREHOUSE";
    render(<Page />);
    expect(screen.getByText("Admins only")).toBeInTheDocument();
    expect(screen.queryByText("document it")).toBeNull();
    expect(asked).toHaveBeenLastCalledWith(null);
  });

  it("an admin sees it", () => {
    render(<Page />);
    expect(screen.getByText("document it")).toBeInTheDocument();
    expect(asked).toHaveBeenLastCalledWith(5);
  });
});

describe("OpenDocument", () => {
  const query = (over: object) => ({ data: undefined as string | undefined, isError: false, error: null as unknown, refetch: vi.fn(), ...over });
  const page = (q: ReturnType<typeof query>) => (
    <OpenDocument kind="INVOICE" id={5} query={q}>
      {(d) => <p>{`document ${d}`}</p>}
    </OpenDocument>
  );

  it("says that there is no such document, and the way to the list", () => {
    render(page(query({ isError: true, error: new ApiError({ status: 404, message: "Invoice not found" }) })));
    expect(screen.getByText("This document can't be found")).toBeInTheDocument();
    expect(screen.queryByText("Invoice not found")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull(); // trying again finds nothing either
    expect(screen.getByRole("link", { name: "Invoices" })).toHaveAttribute("href", "/invoices");
  });

  it("offers to try again when it could not be loaded", async () => {
    const q = query({ isError: true, error: new ApiError({ status: 500, message: "down" }) });
    render(page(q));
    await userEvent.click(screen.getByRole("button", { name: /retry|try again/i }));
    expect(q.refetch).toHaveBeenCalled();
  });

  it("waits for the history and the links, so that they don't push the rest down", () => {
    trailLoading = true;
    const { rerender } = render(page(query({ data: "it" })));
    expect(screen.getByRole("status")).toHaveTextContent("Opening the document…");
    trailLoading = false;
    rerender(page(query({ data: "it" })));
    expect(screen.getByText("document it")).toBeInTheDocument();
  });

  it("keeps a draft on the screen that was just deleted, until the page has closed", () => {
    const { rerender } = render(page(query({ data: "draft" })));
    rerender(page(query({})));
    expect(screen.getByText("document draft")).toBeInTheDocument();
  });
});

describe("useLeave", () => {
  function Gone() {
    const leave = useLeave(INVOICE);
    return <button onClick={leave}>leave</button>;
  }
  const leaveFrom = async () => {
    render(<Gone />);
    await userEvent.click(screen.getByRole("button", { name: "leave" }));
  };

  it("goes back to the list as it was left", async () => {
    startTrail("INVOICE", [{ id: 5 }]);
    arriveAt(INVOICE, "/invoices/5");
    await leaveFrom();
    expect(replace).toHaveBeenCalledWith("/invoices?q=mae");
  });

  it("goes back to the document it was opened from", async () => {
    startTrail("SALES_ORDER");
    arriveAt({ kind: "SALES_ORDER", id: 63, number: "SO-000063" }, "/sales/63");
    followTrail();
    arriveAt(INVOICE, "/invoices/5");
    await leaveFrom();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/sales/63"));
    expect(push).not.toHaveBeenCalled();
  });

  it("opened by its address, it goes to the plain list", async () => {
    act(() => arriveAt(INVOICE, "/invoices/5"));
    await leaveFrom();
    expect(replace).toHaveBeenCalledWith("/invoices");
  });
});
