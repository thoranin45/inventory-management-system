import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api/errors";

const api = vi.hoisted(() => ({ role: "ADMIN", get: vi.fn(), sell: vi.fn(), receipt: vi.fn(), print: vi.fn() }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { id: 5, username: "till", role: api.role } }) }));
vi.mock("@/components/shell/user-menu", () => ({ UserMenu: () => <div>account</div> }));
vi.mock("@/lib/pdf/print", () => ({ usePrintPdf: () => api.print }));
vi.mock("@/lib/api/binary", () => ({ bffBinary: async (path: string) => ({ blob: await api.receipt(path) }) }));
vi.mock("@/components/documents/doc-preview", () => ({ PdfPages: ({ label }: { label: string }) => <div>pages of {label}</div> }));
vi.mock("@/lib/api/browser", () => ({
  bffJson: async (path: string, _schema: unknown, init: { method?: string; query?: Record<string, string>; json?: unknown } = {}) => ({
    data: await (init.method === "POST" ? api.sell(init.json) : api.get(path.replace("/api/bff/counter-sales/", ""), init.query ?? {})),
  }),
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
  api.role = "ADMIN";
  api.get.mockImplementation(async (what: string, query: Record<string, string>) => {
    if (what === "start") return { vat_rate: "7.00", promptpay: true, walk_in_name: "Walk-in", quick: [TEA] };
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
});
