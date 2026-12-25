import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api/errors";

const api = vi.hoisted(() => ({ role: "ADMIN", get: vi.fn(), sell: vi.fn(), post: vi.fn(), choose: vi.fn(), receipt: vi.fn(), print: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: api.push }) }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { id: 5, username: "till", role: api.role } }) }));
vi.mock("@/components/shell/user-menu", () => ({ UserMenu: () => <div>account</div> }));
vi.mock("@/lib/pdf/print", () => ({ usePrintPdf: () => api.print }));
vi.mock("@/lib/api/binary", () => ({ bffBinary: async (path: string) => ({ blob: await api.receipt(path) }) }));
vi.mock("@/components/documents/doc-preview", () => ({ PdfPages: ({ label }: { label: string }) => <div>pages of {label}</div> }));
vi.mock("@/lib/api/browser", () => ({
  bffJson: async (path: string, _schema: unknown, init: { method?: string; query?: Record<string, string>; json?: unknown } = {}) => {
    const what = path.replace("/api/bff/", "").replace("counter-sales/", "");
    if (init.method === "POST") return { data: await (what === "counter-sales" ? api.sell(init.json) : api.post(what, init.json)) };
    return { data: await (init.method === "PUT" ? api.choose(init.json) : api.get(what, init.query ?? {})) };
  },
}));

import { CounterView } from "./counter-view";

const TEA = { id: 2, sku: "TEA", name: "Thai tea", unit_name: "bag", image_url: "/uploads/products/product_2.png", price: "150.00", available: "9.000", units: [] };
const CUP = {
  id: 1, sku: "CUP", name: "Paper cup", unit_name: "pack", price: "55.00", available: "86.000",
  units: [{ unit_id: 3, unit_name: "carton", factor: "20.000", price: "1000.00" }],
};
const CODES: Record<string, unknown> = {
  "2000000000121": { scanned: true, unit_id: null, products: [TEA] },
  "2000000090015": { scanned: true, unit_id: 3, products: [CUP] },
  "885": { scanned: false, unit_id: null, products: [TEA] }, // a part of somebody's code
  tea: { scanned: false, unit_id: null, products: [TEA] },
  a: { scanned: false, unit_id: null, products: [CUP, TEA] },
};
const SOLD = {
  id: 31, so_number: "SO-9", invoice_number: "INV-9", receipt_number: "RC-9", payment_method: "CASH", amount_due: "150.00",
  cash_received: "500.00", cash_change: "350.00", in_ledger: true, repeated: false, differs: false,
};

const SHIFT = { id: 4, opened_at: "2026-12-24T01:00:00+00:00", opening_cash: "500.00", cash_moves: [] as { id: number; amount: string; reason: string; created_at: string }[] };
const START = { vat_rate: "7.00", promptpay: true, walk_in_name: "Walk-in", quick: [TEA], quick_chosen: false, shift: SHIFT as typeof SHIFT | null, cashier_discount_percent: "0.00" };
const RECENT = [
  { id: 31, receipt_number: "RC-9", payment_method: "CASH", amount_due: "150.00", cash_change: "350.00", sold_at: "2026-12-24T07:30:00+00:00", sold_by: "till", voided: false, refunded: "0.00" },
  { id: 30, receipt_number: "RC-8", payment_method: "TRANSFER", amount_due: "55.00", cash_change: null, sold_at: "2026-12-24T07:20:00+00:00", sold_by: "other", voided: true, refunded: "0.00" },
];
const CLOSED = {
  id: 4, username: "till", opened_at: SHIFT.opened_at, opening_cash: "500.00", closed_at: "2026-12-24T11:00:00+00:00", closed_by: "till", counted_cash: "500.00",
  expected_cash: "500.00", difference: "0.00", note: null, cash_sales: "0.00", transfer_sales: "0.00", discounts: "0.00", cash_sales_count: 0, transfer_sales_count: 0,
  voided_count: 0, cash_refunds: "0.00", transfer_refunds: "0.00", refund_count: 0, cash_in: "0.00", cash_out: "0.00",
};
const SALE = {
  id: 31, receipt_number: "RC-9", sold_at: "2026-12-24T07:30:00+00:00", sold_by: "till", payment_method: "CASH", amount_due: "270.00", voided: false, customer_name: null,
  lines: [{
    invoice_item_id: 71, description: "TEA Thai tea", quantity: "2.000", unit_price: "150.0000", discount_amount: "30.00", line_total: "270.00", unit_name: "bag",
    unit_factor: "1.000", base_unit_name: "bag", returned_quantity: "0.000", taken_amount: "0.00", left_quantity: "2.000",
  }],
  refunds: [],
};
/** The browser's own Back, on the page's own entry. */
const pressBack = () =>
  act(async () => {
    const gone = new Promise((r) => window.addEventListener("popstate", r, { once: true }));
    window.history.back();
    await gone;
  });

function open() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CounterView />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
const scan = () => screen.getByRole("combobox");
const total = () => screen.getByTestId("counter-total").textContent;
const cash = () => screen.getByLabelText("Received");
const rows = () => screen.queryAllByRole("row").slice(1).map((r) => `${(within(r).getByRole("textbox") as HTMLInputElement).value} ${r.querySelector("td div")?.textContent}`);
/** as a scanner does it, wherever the cursor is */
const shoot = async (user: ReturnType<typeof userEvent.setup>, code: string) => {
  await user.keyboard(`${code}{Enter}`);
  await waitFor(() => expect(screen.queryByText("Looking up the product…")).toBeNull());
};

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  window.history.pushState(null, "", "/counter"); // a page of its own for each test
  api.role = "ADMIN";
  api.get.mockImplementation(async (what: string, query: Record<string, string>) => {
    if (what === "start") return START;
    if (what === "recent") return RECENT;
    if (what === "products") return CODES[query.search] ?? { scanned: false, unit_id: null, products: [] };
    if (what === "basket") return [TEA, CUP];
    if (what === "payment-qr") return { amount: query.amount, payee: "Sample Co", promptpay_id_display: "x-1234", modules: ["10", "01"] };
    return [{ id: 7, name: "Somchai", phone: "0811111111" }];
  });
  api.sell.mockResolvedValue(SOLD);
  api.receipt.mockResolvedValue(new Blob(["pdf"]));
});

describe("CounterView", () => {
  it("scans, takes cash, shows the change of the server and prints", async () => {
    const user = open();
    expect(await screen.findByRole("button", { name: /Thai tea/ })).toBeInTheDocument();
    await shoot(user, "2000000000121");
    expect(total()).toBe("150.00");
    expect(screen.getByRole("button", { name: "Type the cash received" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "500" }));
    expect(screen.getByText("350.00")).toBeInTheDocument();
    await user.keyboard("{F9}");

    expect(await screen.findByTestId("counter-done-amount")).toHaveTextContent("350.00");
    expect(api.sell).toHaveBeenCalledTimes(1);
    expect(api.sell.mock.calls[0][0]).toMatchObject({ items: [{ product_id: 2, quantity: "1" }], expected_total: "150.00", payment_method: "CASH", cash_received: "500.00" });
    await waitFor(() => expect(api.print).toHaveBeenCalledTimes(1));
    expect(api.receipt).toHaveBeenCalledWith("/api/bff/counter-sales/31/receipt");
    expect(screen.getByText(/posted to the ledger/)).toBeInTheDocument();
    // the receipt itself only when it is asked for
    expect(screen.queryByText("pages of RC-9")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show receipt" }));
    expect(await screen.findByText("pages of RC-9")).toBeInTheDocument();
  });

  it("the next scan starts the next bill, under another id", async () => {
    const user = open();
    await shoot(user, "2000000000121");
    await user.click(screen.getByRole("button", { name: "Exact" }));
    await user.keyboard("{F9}");
    await screen.findByTestId("counter-done-amount");
    await shoot(user, "2000000090015");
    expect(rows()).toEqual(["1 Paper cup"]);
    expect(total()).toBe("1,000.00");
    await user.click(screen.getByRole("button", { name: "Exact" }));
    await user.keyboard("{F9}");
    await screen.findByTestId("counter-done-amount");
    const [first, second] = api.sell.mock.calls.map((c) => c[0].client_request_id);
    expect(first).not.toBe(second);
  });

  it("a scan while the cursor is in a number field is a scan, not a number", async () => {
    const user = open();
    await shoot(user, "2000000000121");
    await user.click(cash());
    await user.keyboard("2");
    await new Promise((r) => setTimeout(r, 80)); // a person typed that one
    await shoot(user, "2000000000121");
    expect(rows()).toEqual(["2 Thai tea"]);
    expect(cash()).toHaveValue("");
    await user.click(screen.getByLabelText("Quantity of Thai tea"));
    await new Promise((r) => setTimeout(r, 80));
    await shoot(user, "2000000090015");
    expect(rows()).toEqual(["1 Paper cup", "2 Thai tea"]);
    expect(scan()).toHaveFocus();
  });

  it("a bad scan is said out loud and adds nothing; words with one answer add it", async () => {
    const user = open();
    await shoot(user, "999999");
    expect(screen.getByText("Not found: 999999")).toBeInTheDocument();
    await user.type(scan(), "885{Enter}");
    await screen.findByRole("option", { name: /Thai tea/ });
    expect(rows()).toEqual([]);
    await user.clear(scan());
    await user.type(scan(), "tea{Enter}");
    await waitFor(() => expect(rows()).toEqual(["1 Thai tea"]));
  });

  it("keeps its shape: the reason of a bad scan is inside the field, the notes are there before the goods", async () => {
    const user = open();
    for (const note of ["Exact", "100", "500", "1,000"]) expect(screen.getByRole("button", { name: note })).toBeDisabled();
    await shoot(user, "999999");
    expect(screen.getByText("Not found: 999999").closest("form")).toBe(scan().closest("form"));
    await user.type(scan(), "x");
    expect(screen.queryByText("Not found: 999999")).toBeNull();
  });

  it("shows the product's picture, and a box when there is none", async () => {
    const user = open();
    const quick = await screen.findByRole("button", { name: /Thai tea/ });
    const picture = quick.querySelector("img");
    expect(picture).toHaveAttribute("src", "/api/bff/uploads/products/product_2.png");
    fireEvent.error(picture as HTMLImageElement);
    expect(quick.querySelector("img")).toBeNull();
    expect(quick.querySelector("svg")).not.toBeNull();
    await shoot(user, "2000000090015"); // the cup has no picture
    expect(screen.getAllByRole("row")[1].querySelector("img")).toBeNull();
  });

  it("chooses from the list with the arrow keys", async () => {
    const user = open();
    await user.type(scan(), "a");
    expect(await screen.findAllByRole("option")).toHaveLength(2);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(rows()).toEqual(["1 Thai tea"]);
    expect(scan()).toHaveValue("");
  });

  it("no answer locks the bill, and sending it again uses the same id", async () => {
    api.sell.mockRejectedValueOnce(new ApiError({ kind: "network" })).mockResolvedValueOnce({ ...SOLD, repeated: true });
    const user = open();
    await shoot(user, "2000000000121");
    await user.click(screen.getByRole("button", { name: "500" }));
    await user.keyboard("{F9}");
    expect(await screen.findByRole("alert")).toHaveTextContent("never sold twice");
    expect(scan()).toBeDisabled();
    expect(screen.getByRole("button", { name: "One more of Thai tea" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear" })).toBeDisabled();

    // the page loaded again still knows
    cleanup();
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent("never sold twice");
    await user.click(screen.getByRole("button", { name: "Send again" }));
    expect(await screen.findByText(/Nothing was sold twice/)).toBeInTheDocument();
    expect(api.sell.mock.calls[1][0]).toEqual(api.sell.mock.calls[0][0]);
  });

  it("a refusal says why, takes the new prices and asks for the money again", async () => {
    api.sell.mockRejectedValueOnce(new ApiError({ status: 409, message: "The prices have changed: this bill is now 160.00, not 150.00" }));
    const user = open();
    await shoot(user, "2000000000121");
    await user.click(screen.getByRole("button", { name: "500" }));
    api.get.mockResolvedValue([{ ...TEA, price: "160.00" }]);
    await user.keyboard("{F9}");
    expect(await screen.findByRole("alert")).toHaveTextContent("now 160.00 baht");
    await waitFor(() => expect(total()).toBe("160.00"));
    expect(cash()).toHaveValue("");
    expect(scan()).toBeEnabled();
  });

  it("names what is short", async () => {
    api.sell.mockRejectedValueOnce(new ApiError({ status: 409, message: "Not enough stock: TEA Thai tea (needs 1, has 0 bag)" }));
    const user = open();
    await shoot(user, "2000000000121");
    await user.click(screen.getByRole("button", { name: "Exact" }));
    await user.keyboard("{F9}");
    expect(await screen.findByRole("alert")).toHaveTextContent(/nothing was sold.*TEA Thai tea/);
  });

  it("puts a bill aside and takes it up again, swapping with the one on the counter", async () => {
    const user = open();
    await shoot(user, "2000000000121");
    await user.click(screen.getByRole("button", { name: "Put aside, next customer first" }));
    expect(screen.getByText("Scan a bar code to start")).toBeInTheDocument();
    await shoot(user, "2000000090015");
    await user.click(screen.getByRole("button", { name: /· 1 items/ }));
    await waitFor(() => expect(rows()).toEqual(["1 Thai tea"]));
    expect(screen.getAllByRole("button", { name: /· 1 items/ })).toHaveLength(1);
  });

  it("asks for a QR of exactly the total, and sends no cash", async () => {
    const user = open();
    await shoot(user, "2000000000121");
    await user.click(screen.getByRole("button", { name: "PromptPay QR" }));
    expect(await screen.findByRole("img", { name: "PromptPay QR for 150.00 baht" })).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith("payment-qr", { amount: "150.00" });
    api.sell.mockResolvedValue({ ...SOLD, payment_method: "TRANSFER", cash_received: null, cash_change: null, in_ledger: false });
    await user.click(screen.getByRole("button", { name: "Money is in, print the receipt" }));
    expect(await screen.findByTestId("counter-done-amount")).toHaveTextContent("150.00");
    expect(api.sell.mock.calls[0][0]).not.toHaveProperty("cash_received");
    expect(screen.queryByText(/posted to the ledger/)).toBeNull();
  });

  it("sells to a customer by name", async () => {
    const user = open();
    await shoot(user, "2000000000121");
    await user.click(screen.getByRole("button", { name: "Choose customer" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByRole("searchbox"), "som");
    await user.click(await dialog.findByRole("button", { name: /Somchai/ }));
    await user.click(screen.getByRole("button", { name: "Exact" }));
    await user.keyboard("{F9}");
    await screen.findByTestId("counter-done-amount");
    expect(api.sell.mock.calls[0][0]).toMatchObject({ customer_id: 7 });
  });

  it("the sale stands when printing fails", async () => {
    api.receipt.mockRejectedValueOnce(new Error("no pdf"));
    const user = open();
    await shoot(user, "2000000000121");
    await user.click(screen.getByRole("button", { name: "Exact" }));
    await user.keyboard("{F9}");
    expect(await screen.findByText(/could not be printed. The sale is complete/)).toBeInTheDocument();
    await act(async () => { await user.click(screen.getByRole("button", { name: "Print again" })); });
    await waitFor(() => expect(api.print).toHaveBeenCalledTimes(1));
    expect(api.sell).toHaveBeenCalledTimes(1);
  });

  it("only an admin has a way back to the rest of the app", async () => {
    open();
    expect(screen.getByRole("link", { name: "Back to IMS" })).toHaveAttribute("href", "/dashboard");
    cleanup();
    api.role = "CASHIER";
    open();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("Back does not leave an open bill: it asks, and staying keeps everything", async () => {
    const user = open();
    await shoot(user, "2000000000121");
    await user.click(screen.getByRole("button", { name: "PromptPay QR" }));
    for (let i = 0; i < 2; i++) {
      await pressBack();
      const dialog = within(await screen.findByRole("dialog", { name: "Leave the counter?" }));
      expect(dialog.getByText(/If the customer has sent the money, stay/)).toBeInTheDocument();
      expect(dialog.getByRole("button", { name: "Stay here" })).toHaveFocus(); // a stray Enter stays
      await user.click(dialog.getByRole("button", { name: "Stay here" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
    expect(window.location.pathname).toBe("/counter");
    expect(rows()).toEqual(["1 Thai tea"]);
    expect(api.push).not.toHaveBeenCalled();
  });

  it("asks at the link out as well, and goes where it was meant to when told so", async () => {
    const user = open();
    await shoot(user, "2000000000121");
    await user.click(screen.getByRole("link", { name: "Back to IMS" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Leave the counter" }));
    expect(api.push).toHaveBeenCalledExactlyOnceWith("/dashboard");
  });

  it("the browser asks before the tab is closed on a bill, also on one put aside, and not on an empty page", async () => {
    const closing = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    const user = open();
    expect(closing()).toBe(false);
    await shoot(user, "2000000000121");
    expect(closing()).toBe(true);
    await user.click(screen.getByRole("button", { name: "Put aside, next customer first" }));
    expect(closing()).toBe(true);
  });

  it("Back while the sale is on its way does nothing, and the change stays on the screen until the next customer", async () => {
    let answer: (sale: typeof SOLD) => void = () => {};
    api.sell.mockImplementation(() => new Promise((r) => (answer = r)));
    const user = open();
    await shoot(user, "2000000000121");
    await user.click(screen.getByRole("button", { name: "500" }));
    await user.keyboard("{F9}");
    await pressBack();
    expect(screen.queryByRole("dialog")).toBeNull();
    // a page loaded again right now must not offer to change what may be sold already
    expect(JSON.parse(window.sessionStorage.getItem("akk_counter:5") ?? "").bill.unsure).toBe(true);
    await act(async () => answer(SOLD));
    expect(await screen.findByTestId("counter-done-amount")).toHaveTextContent("350.00");
    await waitFor(() => expect(api.print).toHaveBeenCalledTimes(1));

    await pressBack();
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Stay here" }));
    cleanup();
    open(); // came back, or loaded the page again
    expect(await screen.findByTestId("counter-done-amount")).toHaveTextContent("350.00");
    expect(screen.getByText(/Press Print again if/)).toBeInTheDocument();
    expect(api.print).toHaveBeenCalledTimes(1); // no second paper by itself
    await user.click(screen.getByRole("button", { name: "Next customer" }));
    expect(screen.getByText("Scan a bar code to start")).toBeInTheDocument();
    cleanup();
    open();
    expect(screen.queryByTestId("counter-done-amount")).toBeNull();
  });

  it("clears a bill only after asking", async () => {
    const user = open();
    await shoot(user, "2000000000121");
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Keep it" }));
    expect(rows()).toEqual(["1 Thai tea"]);
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Clear" }));
    expect(rows()).toEqual([]);
  });

  it("shows the last bills and prints one again, without touching the open bill", async () => {
    const user = open();
    await shoot(user, "2000000000121");
    await user.click(screen.getByRole("button", { name: "Last bills" }));
    const dialog = within(await screen.findByRole("dialog"));
    const [first, second] = (await dialog.findAllByRole("listitem")).map((li) => li.textContent);
    expect(first).toMatch(/14:30 · RC-9.*Cash · change 350.00 · till.*150.00/);
    expect(second).toMatch(/RC-8.*Voided · Bank transfer · other/);
    await user.click(dialog.getByRole("button", { name: "Print RC-9 again" }));
    await waitFor(() => expect(api.print).toHaveBeenCalledTimes(1));
    expect(api.receipt).toHaveBeenCalledWith("/api/bff/counter-sales/31/receipt");
    expect(screen.queryByText("pages of RC-8")).toBeNull();
    await user.click(dialog.getAllByRole("button", { name: "Show receipt" })[1]);
    expect(await dialog.findByText("pages of RC-8")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(rows()).toEqual(["1 Thai tea"]));
  });

  it("an admin chooses the product buttons; a cashier has no such button", async () => {
    api.choose.mockImplementation(async ({ product_ids }: { product_ids: number[] }) => ({
      quick: product_ids.map((id) => (id === 1 ? CUP : TEA)),
      quick_chosen: product_ids.length > 0,
    }));
    const user = open();
    await user.click(await screen.findByRole("button", { name: "Edit buttons" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.queryByRole("button", { name: "Go back to what sells most" })).toBeNull();
    await user.type(dialog.getByRole("searchbox"), "a");
    await user.click(await dialog.findByRole("button", { name: /Paper cup.*Add$/ }));
    expect(dialog.getByRole("button", { name: /Paper cup.*Added$/ })).toBeDisabled();
    await user.click(dialog.getByRole("button", { name: "Move Paper cup up" }));
    await user.click(dialog.getByRole("button", { name: "Save buttons" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.choose).toHaveBeenLastCalledWith({ product_ids: [1, 2] });
    const names = () => within(screen.getByRole("group", { name: "Product buttons" })).getAllByRole("button").map((b) => b.textContent);
    expect(names()).toEqual([expect.stringContaining("Paper cup"), expect.stringContaining("Thai tea")]);

    await user.click(screen.getByRole("button", { name: "Edit buttons" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove the button of Thai tea" }));
    await user.click(screen.getByRole("button", { name: "Save buttons" }));
    await waitFor(() => expect(names()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Edit buttons" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Go back to what sells most" }));
    await waitFor(() => expect(api.choose).toHaveBeenLastCalledWith({ product_ids: [] }));

    cleanup();
    api.role = "CASHIER";
    open();
    await screen.findByRole("button", { name: /Thai tea/ });
    expect(screen.queryByRole("button", { name: "Edit buttons" })).toBeNull();
  });

  it("more than six products make a second page of buttons, out of reach until it is shown", async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ ...TEA, id: 10 + i, name: `Tea ${i + 1}` }));
    api.get.mockImplementation(async () => ({ ...START, vat_rate: null, promptpay: false, quick: many, quick_chosen: true }));
    api.role = "CASHIER";
    const user = open();
    const page = async (name: string) => (await screen.findByText(name)).closest("[inert]");
    expect(await page("Tea 6")).toBeNull();
    expect(await page("Tea 7")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Product buttons, page 1 of 2. Next page" }));
    expect(await page("Tea 6")).not.toBeNull();
    expect(await page("Tea 7")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Product buttons, page 2 of 2. Next page" }));
    expect(await page("Tea 1")).toBeNull();
  });

  it("sells nothing before the change in the drawer is counted, and keeps the bill that waits behind it", async () => {
    let shift: typeof SHIFT | null = null;
    api.get.mockImplementation(async (what: string, query: Record<string, string>) => (what === "start" ? { ...START, shift } : CODES[query.search]));
    api.post.mockImplementation(async (what: string, body: { opening_cash: string }) => {
      expect([what, body]).toEqual(["counter-shifts", { opening_cash: "1700.00" }]);
      return (shift = { ...SHIFT, opening_cash: body.opening_cash });
    });
    const user = open();
    expect(await screen.findByRole("heading", { name: "Open a shift before selling" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: "My shift" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open the shift" })).toBeDisabled();
    await user.type(screen.getByLabelText("1000 baht, how many"), "1");
    await user.type(screen.getByLabelText("100 baht, how many"), "7");
    expect(screen.getByLabelText("Change in the drawer")).toHaveValue("1700.00");
    await user.click(screen.getByRole("button", { name: "Open the shift" }));
    await shoot(user, "2000000000121");
    expect(rows()).toEqual(["1 Thai tea"]);

    // an admin closed it meanwhile: the bill is still there when the next shift is open
    shift = null;
    api.sell.mockRejectedValueOnce(new ApiError({ status: 409, message: "Open a shift first" }));
    await user.click(screen.getByRole("button", { name: "Exact" }));
    await user.keyboard("{F9}");
    await user.type(await screen.findByLabelText("Change in the drawer"), "1700");
    await user.click(screen.getByRole("button", { name: "Open the shift" }));
    await waitFor(() => expect(rows()).toEqual(["1 Thai tea"]));
  });

  it("writes down cash that is no sale, once, also when the first answer was lost", async () => {
    api.post.mockRejectedValueOnce(new ApiError({ kind: "network" })).mockResolvedValueOnce({
      ...SHIFT, cash_moves: [{ id: 1, amount: "-40.00", reason: "ice", created_at: "2026-12-24T03:00:00+00:00" }],
    });
    const user = open();
    await user.click(await screen.findByRole("button", { name: "My shift" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("Opened 08:00 with 500.00 baht of change")).toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Take out" }));
    await user.type(dialog.getByLabelText("Amount"), "40");
    await user.type(dialog.getByLabelText("What for"), "ice");
    await user.click(dialog.getByRole("button", { name: "Write it down" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("never written down twice");
    await user.click(dialog.getByRole("button", { name: "Write it down" }));
    expect(await dialog.findByText("−40.00")).toBeInTheDocument();
    expect(api.post.mock.calls[0]).toEqual(["counter-shifts/mine/cash", { client_request_id: expect.any(String), direction: "OUT", amount: "40.00", reason: "ice" }]);
    expect(api.post.mock.calls[1]).toEqual(api.post.mock.calls[0]);
    expect(dialog.getByLabelText("Amount")).toHaveValue("");
  });

  it("closes the shift after asking, and only then says what should have been there", async () => {
    api.post.mockResolvedValue({ ...CLOSED, difference: "-110.00", counted_cash: "1700.00", expected_cash: "1810.00" });
    const user = open();
    await user.click(await screen.findByRole("button", { name: "My shift" }));
    const dialog = within(await screen.findByRole("dialog", { name: "My shift" }));
    expect(dialog.getByRole("button", { name: "Close the shift" })).toBeDisabled();
    expect(dialog.queryByText("Should be there")).toBeNull();
    await user.type(dialog.getByLabelText("Counted in the drawer"), "1700");
    await user.click(dialog.getByRole("button", { name: "Close the shift" }));
    const ask = within(await screen.findByRole("dialog", { name: "Close with 1,700.00 baht?" }));
    expect(api.post).not.toHaveBeenCalled();
    await user.click(ask.getByRole("button", { name: "Close the shift" }));
    expect(await screen.findByTestId("shift-result")).toHaveTextContent("Short110.00");
    expect(api.post).toHaveBeenCalledExactlyOnceWith("counter-shifts/4/close", { counted_cash: "1700.00" });
    expect(screen.getByText("Should be there").nextSibling).toHaveTextContent("1,810.00");
  });

  it("a shift is not closed while a bill may be sold already", async () => {
    api.sell.mockRejectedValueOnce(new ApiError({ kind: "network" }));
    const user = open();
    await shoot(user, "2000000000121");
    await user.click(screen.getByRole("button", { name: "Exact" }));
    await user.keyboard("{F9}");
    await screen.findByRole("alert");
    await user.click(screen.getByRole("button", { name: "My shift" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByLabelText("Counted in the drawer"), "500");
    expect(dialog.getByText(/Press “Send again” on it/)).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Close the shift" })).toBeDisabled();
  });

  it("an admin gives a discount without asking anybody", async () => {
    const user = open();
    await shoot(user, "2000000000121");
    await user.click(screen.getByRole("button", { name: "Give a discount on Thai tea" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Discount on Thai tea" }));
    await user.click(dialog.getByRole("button", { name: "10%" }));
    expect(dialog.getByTestId("discount-after")).toHaveTextContent("135.00");
    await user.click(dialog.getByRole("button", { name: "Use the discount" }));
    await waitFor(() => expect(total()).toBe("135.00"));
    await user.click(screen.getByRole("button", { name: "Exact" }));
    await user.keyboard("{F9}");
    await screen.findByTestId("counter-done-amount");
    expect(api.sell.mock.calls[0][0]).toMatchObject({ items: [{ product_id: 2, quantity: "1", discount_amount: "15.00" }], expected_total: "135.00" });
    expect(api.post).not.toHaveBeenCalled();
  });

  it("above the limit of a cashier an admin approves first: no QR before that, and a wrong password is not kept", async () => {
    api.role = "CASHIER";
    api.get.mockImplementation(async (what: string, query: Record<string, string>) =>
      what === "start" ? { ...START, cashier_discount_percent: "10.00" }
        : what === "payment-qr" ? { amount: query.amount, payee: null, promptpay_id_display: "x", modules: ["1"] }
          : what === "basket" ? [TEA] : CODES[query.search]);
    const user = open();
    const take = async (baht: string) => {
      await user.click(screen.getByRole("button", { name: /^Discount on the bill/ }));
      const dialog = within(await screen.findByRole("dialog", { name: "Discount on the bill" }));
      expect(dialog.getByText(/take off 10% of the bill \(15.00 baht\)/)).toBeInTheDocument();
      await user.clear(dialog.getByLabelText("Baht"));
      await user.type(dialog.getByLabelText("Baht"), `${baht}{Enter}`);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    };
    await shoot(user, "2000000000121");
    await user.click(screen.getByRole("button", { name: "PromptPay QR" }));
    await take("15");
    expect(await screen.findByRole("img", { name: "PromptPay QR for 135.00 baht" })).toBeInTheDocument();
    await take("30");
    expect(screen.getByText("The QR shows here once the discount is approved")).toBeInTheDocument();
    expect(api.get).not.toHaveBeenCalledWith("payment-qr", { amount: "120.00" });

    api.post.mockRejectedValueOnce(new ApiError({ status: 403, message: "The admin's name or password is wrong" })).mockResolvedValueOnce({ approval: "note-1", approved_by: "boss" });
    await user.keyboard("{F9}");
    const dialog = within(await screen.findByRole("dialog", { name: "An admin approves" }));
    await user.type(dialog.getByLabelText("Admin's username"), "boss");
    await user.type(dialog.getByLabelText("Password"), "wrong{Enter}");
    expect(await dialog.findByRole("alert")).toHaveTextContent("The name or the password is wrong");
    expect(dialog.getByLabelText("Password")).toHaveValue("");
    await user.type(dialog.getByLabelText("Password"), "right{Enter}");
    expect(await screen.findByRole("img", { name: "PromptPay QR for 120.00 baht" })).toBeInTheDocument();
    expect(api.sell).not.toHaveBeenCalled(); // the money comes first
    await user.click(screen.getByRole("button", { name: "Money is in, print the receipt" }));
    await screen.findByTestId("counter-done-amount");
    const sold = api.sell.mock.calls[0][0];
    expect(sold).toMatchObject({ bill_discount: "30.00", approval: "note-1", expected_total: "120.00" });
    expect(api.post.mock.calls[1]).toEqual(["approvals", { purpose: "DISCOUNT", client_request_id: sold.client_request_id, amount: "30.00", username: "boss", password: "right" }]);
    expect(JSON.stringify(window.sessionStorage)).not.toContain("right");
  });

  it("takes goods back by the last figures of the receipt; a lost answer is sent again as it was", async () => {
    api.role = "CASHIER";
    const lookups: string[] = [];
    api.get.mockImplementation(async (what: string, query: Record<string, string>) => {
      if (what === "sale") return lookups.push(query.receipt) && SALE;
      return what === "start" ? START : [];
    });
    const user = open();
    await user.click(await screen.findByRole("button", { name: "Refund" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByLabelText("Receipt number"), "9{Enter}");
    await dialog.findByText("RC-9");
    expect(lookups).toEqual([expect.stringMatching(/^RC-20\d\d-0009$/)]);
    expect(dialog.getByRole("button", { name: "Choose what comes back" })).toBeDisabled();
    await user.click(dialog.getByRole("button", { name: "One more of TEA Thai tea" }));
    expect(dialog.getByTestId("refund-total")).toHaveTextContent("135.00");
    await user.clear(dialog.getByLabelText("How much of TEA Thai tea comes back"));
    await user.type(dialog.getByLabelText("How much of TEA Thai tea comes back"), "3");
    expect(dialog.getByRole("button", { name: "More than can come back" })).toBeDisabled();
    await user.click(dialog.getByRole("button", { name: "The whole bill" }));
    expect(dialog.getByTestId("refund-total")).toHaveTextContent("270.00");
    expect(dialog.getByRole("button", { name: "Give a reason" })).toBeDisabled();
    await user.click(dialog.getByRole("button", { name: "Faulty goods" }));

    api.post.mockResolvedValueOnce({ approval: "note-2", approved_by: "boss" }).mockRejectedValueOnce(new ApiError({ kind: "network" })).mockResolvedValueOnce({
      id: 6, number: "ADJ-6", amount: "270.00", method: "CASH", refunded_at: "2026-12-24T08:00:00+00:00", repeated: true, differs: false,
    });
    await user.click(dialog.getByRole("button", { name: "Next: an admin approves" }));
    await user.type(await dialog.findByLabelText("Admin's username"), "boss");
    await user.type(dialog.getByLabelText("Password"), "right{Enter}");
    expect(await dialog.findByRole("alert")).toHaveTextContent("never given back twice");
    expect(dialog.getByRole("button", { name: "The whole bill" })).toBeDisabled();
    await user.click(dialog.getByRole("button", { name: "Send again" }));
    expect(await dialog.findByTestId("refund-done-amount")).toHaveTextContent("270.00");
    const [approval, first, second] = api.post.mock.calls;
    expect(first).toEqual(["31/refunds", {
      client_request_id: expect.any(String), items: [{ invoice_item_id: 71, quantity: "2" }], expected_amount: "270.00", method: "CASH", reason: "Faulty goods", approval: "note-2",
    }]);
    expect(second).toEqual(first);
    expect(approval).toEqual(["approvals", { purpose: "REFUND", client_request_id: first[1].client_request_id, sale_id: 31, amount: "270.00", username: "boss", password: "right" }]);
    await waitFor(() => expect(api.print).toHaveBeenCalledTimes(1));
    expect(api.receipt).toHaveBeenCalledExactlyOnceWith("/api/bff/counter-sales/refunds/6/slip");
  });

  it("an admin takes goods back from the last bills without an approval; a bill that changed is read again", async () => {
    let left = "2.000";
    const before = api.get.getMockImplementation()!;
    api.get.mockImplementation(async (what: string, query: Record<string, string>) =>
      what === "sale" ? { ...SALE, lines: [{ ...SALE.lines[0], left_quantity: left, returned_quantity: left === "2.000" ? "0.000" : "1.000", taken_amount: left === "2.000" ? "0.00" : "135.00" }] } : before(what, query));
    api.post.mockImplementationOnce(async () => {
      left = "1.000";
      throw new ApiError({ status: 409, message: "TEA Thai tea: only 1.000 can still come back" });
    });
    const user = open();
    await user.click(await screen.findByRole("button", { name: "Last bills" }));
    await user.click(await screen.findByRole("button", { name: "Take goods of RC-9 back" }));
    expect(screen.queryByRole("button", { name: "Take goods of RC-8 back" })).toBeNull(); // voided
    const dialog = within(await screen.findByRole("dialog", { name: "Take goods back" }));
    await user.click(await dialog.findByRole("button", { name: "All of TEA Thai tea" }));
    await user.click(dialog.getByRole("button", { name: "Wrong item sold" }));
    await user.click(dialog.getByRole("button", { name: "Give back 270.00 baht" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("TEA Thai tea: less can come back than that");
    expect(await dialog.findByText(/can still return 1 bag/)).toBeInTheDocument();
    expect(api.post.mock.calls[0][1]).not.toHaveProperty("approval");
  });
});
