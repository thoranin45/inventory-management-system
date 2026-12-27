import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api/errors";

const nav = vi.hoisted(() => ({ query: "", redraw: () => {} }));
vi.mock("next/navigation", async () => {
  const React = await import("react");
  const go = (to: string) => {
    nav.query = new URL(to, "http://x").search;
    nav.redraw();
  };
  return {
    usePathname: () => "/shop",
    useRouter: () => ({ push: go, replace: go }),
    useSearchParams: () => {
      const [, draw] = React.useReducer((n: number) => n + 1, 0);
      React.useEffect(() => {
        nav.redraw = draw;
      }, []);
      return new URLSearchParams(nav.query);
    },
  };
});
const api = vi.hoisted(() => ({ catalogue: vi.fn(), send: vi.fn(), mine: vi.fn(), order: vi.fn(), signOut: vi.fn() }));
vi.mock("@/lib/api/browser", () => ({
  bffJson: async (path: string, _schema: unknown, init: { method?: string; json?: unknown }) => {
    if (init.method === "DELETE") return { data: await api.signOut(path) };
    if (init.method === "POST") return { data: await api.send(init.json) };
    if (path === "/api/public/shop/orders") return { data: await api.mine() };
    if (path.startsWith("/api/public/shop/orders/")) return { data: await api.order(path.split("/").at(-1)) };
    return { data: await api.catalogue() };
  },
}));

import { forgetRead } from "@/lib/shop-memory";
import { putInCart } from "./goods";
import { ShopView } from "./shop-view";

const bottle = { unit_id: null, unit_name: "bottle", factor: null, price: "10.00" };
const carton = { unit_id: 2, unit_name: "carton", factor: "12.000", price: "100.00" };
const WATER = { id: 5, name: "Drinking water", category: "Drinks", has_image: false, choices: [bottle, carton] };
const SUGAR = { id: 6, name: "Sugar", category: "Dry", has_image: true, choices: [{ unit_id: null, unit_name: "kilo", factor: null, price: "24.50" }] };
const shop = (...products: object[]) => ({ shop: { name_th: "ร้านตัวอย่าง", name_en: "Sample Shop" }, products, line_login: false });
const withLine = () => ({ ...shop(WATER, SUGAR), line_login: true });
const STATUS = {
  id: 42, token: "42-tok", stage: "SENT", received_at: "2026-12-27T03:00:00Z", so_number: "SO-000231", pickup: false,
  lines: [{ text: "Drinking water", quantity: "2", unit: "carton" }],
  amounts: { goods: "200.00", delivery_fee: "50.00", other: "0.00", total: "250.00" },
  shipped_at: "2026-12-27T09:00:00Z", carrier: "Sample Express", tracking_number: "TH0123456789",
};
const PERSON = { pickup: false, name: "Khun Sample", phone: "081-111-1111", address: "99/9 Sample Road", note: "" };
const TWO_CARTONS = { product_id: 5, unit_id: 2, quantity: "2" };

function start(memory: object = {}, view: string | null = null) {
  localStorage.setItem("ims_shop", JSON.stringify({ cart: [], contact: PERSON, pending: null, past: [], ...memory }));
  forgetRead();
  nav.query = view ? `?view=${view}` : "";
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ShopView /></QueryClientProvider>);
  return userEvent.setup();
}
const kept = () => JSON.parse(localStorage.getItem("ims_shop")!);
const button = (name: string | RegExp) => screen.findByRole("button", { name });

beforeEach(() => {
  cleanup();
  localStorage.clear();
  api.catalogue.mockReset().mockResolvedValue(shop(WATER, SUGAR));
  api.send.mockReset().mockResolvedValue({ id: 31, repeated: false, changed: false, token: "31-tok" });
  api.mine.mockReset().mockResolvedValue({ signed_in: false, orders: [] });
  api.order.mockReset().mockResolvedValue(STATUS);
  api.signOut.mockReset().mockResolvedValue(null);
  sessionStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
});

describe("the order page", () => {
  it("finds a product, takes a unit and how many, and sends the order at the prices shown", async () => {
    const user = start();
    expect(await screen.findByRole("heading", { name: "Sample Shop" })).toBeInTheDocument();
    await user.type(screen.getByRole("searchbox"), "wat");
    expect(screen.queryByText("Sugar")).toBeNull();
    await user.click(await button(/Drinking water/));
    const sheet = within(await screen.findByRole("dialog", { name: "Drinking water" }));
    await user.click(sheet.getByRole("radio", { name: /carton of 12 bottle/ }));
    await user.click(sheet.getByRole("button", { name: "More Drinking water" }));
    await user.click(sheet.getByRole("button", { name: /Add to cart ฿200.00/ }));
    await user.click(await button(/Open cart, 1 items/));
    await user.type(screen.getByLabelText(/Tell the shop/), "Call first");
    await user.click(await button("Send to the shop"));

    expect(await screen.findByText("Order #31")).toBeInTheDocument();
    const { order_key, ...sent } = api.send.mock.calls[0][0];
    expect(order_key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(sent).toEqual({ ...PERSON, note: "Call first", lines: [{ ...TWO_CARTONS, unit_price: "100.00" }] });
    expect(kept()).toMatchObject({ cart: [], pending: null, contact: PERSON, past: [{ id: 31, token: "31-tok", lines: [TWO_CARTONS] }] });
    expect(api.mine).not.toHaveBeenCalled(); // this shop has no signing in with LINE
    await user.click(await button("Track the order"));
    await waitFor(() => expect(api.order).toHaveBeenCalledWith("31-tok"));
  });

  it("types a part of a kilo, and an entry that is no quantity changes nothing", async () => {
    const user = start({ cart: [{ product_id: 6, unit_id: null, quantity: "1" }] }, "cart");
    const amount = await screen.findByRole("textbox", { name: "Quantity of Sugar" });
    await user.clear(amount);
    await user.type(amount, "0.5");
    expect(kept().cart[0].quantity).toBe("0.5");
    await user.clear(amount);
    await user.type(amount, "abc");
    await user.tab();
    expect(amount).toHaveValue("0.5");
    await user.click(await button("Remove Sugar"));
    expect(await screen.findByText("The cart is empty")).toBeInTheDocument();
  });

  it("asks for what is missing, and for no address when the customer comes for it", async () => {
    const user = start({ cart: [TWO_CARTONS], contact: { ...PERSON, name: "", address: "" } }, "cart");
    await user.click(await button("Send to the shop"));
    expect(screen.getByLabelText("Name")).toHaveFocus();
    expect(screen.getByText("Enter an address")).toBeInTheDocument();
    expect(api.send).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText("Name"), "Khun Sample");
    await user.click(await button("Pick up"));
    await user.click(await button("Send to the shop"));
    await waitFor(() => expect(api.send).toHaveBeenCalled());
    expect(api.send.mock.calls[0][0]).toMatchObject({ pickup: true, address: null });
  });

  it("uses the same key again when the answer was lost, even after the page was closed", async () => {
    api.send.mockRejectedValueOnce(ApiError.network(new Error("offline")));
    let user = start({ cart: [TWO_CARTONS] }, "cart");
    await user.click(await button("Send to the shop"));
    expect(await screen.findByRole("alert")).toHaveTextContent("it will not become two orders");
    const memory = kept();
    cleanup();
    user = start(memory, "cart");
    await user.click(await button("Send to the shop"));
    await screen.findByText("Order #31");
    const [first, second] = api.send.mock.calls.map(([json]) => json.order_key);
    expect(second).toBe(first);
  });

  it("says so when the shop has the version from before the cart was edited, and keeps the edited cart", async () => {
    api.send.mockResolvedValue({ id: 31, repeated: true, changed: true, token: "31-tok" });
    const edited = { ...TWO_CARTONS, quantity: "3" };
    const user = start({ cart: [edited], pending: { key: "00000000-0000-4000-8000-000000000001", lines: [TWO_CARTONS] } }, "cart");
    await user.click(await button("Send to the shop"));
    expect(await screen.findByText(/has not reached the shop/)).toBeInTheDocument();
    expect(kept()).toMatchObject({ cart: [edited], pending: null, past: [{ id: 31, lines: [TWO_CARTONS] }] });
  });

  it("shows the new prices when they changed before the order was sent", async () => {
    api.send.mockRejectedValue(new ApiError({ status: 409, message: "The products or prices have changed. Check the cart again" }));
    const user = start({ cart: [TWO_CARTONS] }, "cart");
    const send = await button("Send to the shop");
    api.catalogue.mockResolvedValue(shop({ ...WATER, choices: [bottle, { ...carton, price: "120.00" }] }));
    await user.click(send);
    expect(await screen.findByRole("alert")).toHaveTextContent("Prices or products have just changed");
    expect(await screen.findAllByText("฿240.00")).toHaveLength(2);
  });

  it("orders again at today's prices, without what the shop stopped selling", async () => {
    const past = [{ id: 20, at: "2026-12-20T03:00:00Z", changed: false, lines: [TWO_CARTONS, { product_id: 99, unit_id: null, quantity: "1" }] }];
    const user = start({ past });
    await user.click(await button("My orders"));
    expect(screen.queryByRole("button", { name: "Track order #20" })).toBeNull(); // sent before orders had a link
    expect(screen.getByText(/1 items are no longer sold/)).toBeInTheDocument();
    await user.click(await button(/Put in the cart again ฿200.00/));
    expect(await screen.findByRole("heading", { name: "Cart and delivery" })).toBeInTheDocument();
    expect(kept().cart).toEqual([TWO_CARTONS]);
  });

  it("clears what the phone remembers, after a second tap", async () => {
    const user = start({ past: [{ id: 20, at: "2026-12-20T03:00:00Z", changed: false, lines: [TWO_CARTONS] }] }, "again");
    await user.click(await button("Clear the history on this phone"));
    expect(kept().past).toHaveLength(1);
    await user.click(await button("Tap again to clear"));
    expect(kept()).toMatchObject({ past: [], contact: { name: "", phone: "", address: "" } });
  });

  it("tells a closed shop from one that can't be reached, and survives a broken memory", async () => {
    api.catalogue.mockResolvedValue(shop());
    start({ cart: "broken" });
    expect(await screen.findByText(/doesn't take orders on this page yet/)).toBeInTheDocument();
    cleanup();
    api.catalogue.mockRejectedValue(ApiError.network(new Error("down")));
    const user = start();
    expect(await screen.findByRole("alert")).toHaveTextContent("can't be opened");
    api.catalogue.mockResolvedValue(shop(WATER));
    await user.click(await button("Try again"));
    expect(await screen.findByText("Drinking water")).toBeInTheDocument();
  });

  it("follows the cart of another tab", async () => {
    start();
    await screen.findByText("Sugar");
    localStorage.setItem("ims_shop", JSON.stringify({ cart: [TWO_CARTONS], contact: PERSON, pending: null, past: [] }));
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: "ims_shop" })));
    expect(await button(/Open cart, 1 items/)).toBeInTheDocument();
  });
});

describe("where an order is", () => {
  it("shows the stage, the parcel and what was agreed, without the products of the shop", async () => {
    start({}, "order&order=42-tok");
    expect(await screen.findByRole("heading", { name: "Sent" })).toBeInTheDocument();
    expect([api.order.mock.calls, api.catalogue.mock.calls]).toEqual([[["42-tok"]], []]);
    const parcel = within(screen.getByRole("region", { name: "Parcel" }));
    expect([parcel.getByText("Sample Express"), parcel.getByText("TH0123456789")]).toHaveLength(2);
    const goods = within(screen.getByRole("region", { name: "Goods the shop confirmed" }));
    expect(goods.getByText("2 carton")).toBeInTheDocument();
    expect(goods.getByText("Delivery").nextSibling).toHaveTextContent("฿50.00");
    expect(goods.getByText("Total").nextSibling).toHaveTextContent("฿250.00");
    expect(goods.queryByText("VAT")).toBeNull();
  });

  it("tells a customer who comes for the goods when to come, and marks that step", async () => {
    api.order.mockResolvedValue({ ...STATUS, stage: "READY", pickup: true, carrier: null, tracking_number: null });
    start({}, "order&order=42-tok");
    expect(await screen.findByRole("heading", { name: "Ready to pick up" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").find((li) => li.getAttribute("aria-current") === "step")).toHaveTextContent("Ready to pick up");
    expect(screen.queryByRole("region", { name: "Parcel" })).toBeNull();
  });

  it("tells a link that no longer works from a moment without an answer", async () => {
    api.order.mockRejectedValue(new ApiError({ status: 410, message: "This link has expired" }));
    start({}, "order&order=42-tok");
    expect(await screen.findByRole("alert")).toHaveTextContent("its link has expired");
    cleanup();
    api.order.mockRejectedValueOnce(ApiError.network(new Error("down"))).mockResolvedValue(STATUS);
    const user = start({}, "order&order=42-tok");
    await user.click(await button("Try again"));
    expect(await screen.findByRole("heading", { name: "Sent" })).toBeInTheDocument();
  });
});

describe("signing in with LINE", () => {
  const inside = (agent: string) => vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
  const replace = vi.fn();
  beforeEach(() => {
    replace.mockReset();
    api.catalogue.mockResolvedValue(withLine());
    vi.stubGlobal("location", { ...window.location, replace });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("happens by itself inside LINE, once a visit", async () => {
    inside("Mozilla/5.0 (Linux; Android 15) Chrome/131 Mobile Line/15.1.0");
    start({}, "again");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/api/public/line-login?back=again"));
    cleanup();
    start();
    await screen.findByText("Sugar");
    await waitFor(() => expect(api.mine).toHaveBeenCalledTimes(2));
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it("is only offered in another browser", async () => {
    inside("Mozilla/5.0 (Linux; Android 15) Chrome/131 Mobile");
    start({}, "again");
    expect(await screen.findByRole("link", { name: /Sign in with LINE/ })).toHaveAttribute("href", "/api/public/line-login?back=again");
    expect(replace).not.toHaveBeenCalled();
  });

  it("shows the account's orders with those of this phone, each once, and signs out", async () => {
    const known = { ...STATUS, again: [{ product_id: 5, unit_id: 2, quantity: "2.000" }] };
    api.mine.mockResolvedValue({ signed_in: true, orders: [known, { ...STATUS, id: 40, token: "40-tok", stage: "RECEIVED", again: [] }] });
    const past = [{ id: 42, at: "2026-12-27T03:00:00Z", changed: false, lines: [TWO_CARTONS] }, { id: 41, at: "2026-12-26T03:00:00Z", changed: false, token: "41-tok", lines: [TWO_CARTONS] }];
    const user = start({ past });
    await user.click(await button("My orders"));
    await screen.findByText("Waiting for the shop");
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Order #42", "Order #41", "Order #40"]);
    const newest = within(screen.getByRole("region", { name: "Order #42" }));
    expect(newest.getByText("Sent")).toBeInTheDocument();
    await user.click(newest.getByRole("button", { name: /Put in the cart again ฿200.00/ }));
    expect(kept().cart).toEqual([TWO_CARTONS]);

    await user.click(await button("Back"));
    await user.click(await button("My orders"));
    await user.click(await button(/sign out of LINE/));
    api.mine.mockResolvedValue({ signed_in: false, orders: [] });
    await user.click(await button("Tap again to clear"));
    await waitFor(() => expect(screen.queryByText("Order #42")).toBeNull());
    expect([api.signOut.mock.calls, kept().past]).toEqual([[["/api/public/line-login"]], []]);
  });

  it("still shows what the phone remembers when the shop can't be asked", async () => {
    api.mine.mockRejectedValue(ApiError.network(new Error("down")));
    start({ past: [{ id: 41, at: "2026-12-26T03:00:00Z", changed: false, lines: [TWO_CARTONS] }] }, "again");
    expect(await screen.findByText(/only this phone's are shown/)).toBeInTheDocument();
    expect(screen.getByText("Order #41")).toBeInTheDocument();
  });
});

describe("putInCart", () => {
  it("adds to the same product in the same unit, and leaves a sum that is too large", () => {
    const half = { product_id: 6, unit_id: null, quantity: "0.5" };
    expect(putInCart([half], [half, TWO_CARTONS])).toEqual([{ ...half, quantity: "1" }, TWO_CARTONS]);
    expect(putInCart([{ ...half, quantity: "10" }], [{ ...half, quantity: "20" }])[0].quantity).toBe("30");
    expect(putInCart([{ ...half, quantity: "999999" }], [{ ...half, quantity: "1" }])[0].quantity).toBe("999999");
  });
});
