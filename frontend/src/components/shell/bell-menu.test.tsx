import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

let username = "somchai";
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { username, role: "admin" } }) }));
const refetch = vi.fn();
let bell: { data?: { code: string; count: number }[]; isError: boolean };
vi.mock("@/lib/query/hooks", () => ({ useAttentionBell: () => ({ ...bell, refetch }) }));

import { BELL_LINES, BellMenu } from "./bell-menu";

const button = () => screen.getByRole("button", { name: /^Notifications/ });
const mark = () => screen.queryByTestId("bell-mark");

beforeEach(() => {
  username = "somchai";
  window.localStorage.clear();
  refetch.mockReset();
  bell = { data: [{ code: "EXPIRED", count: 2 }, { code: "TO_PICK", count: 1234 }], isError: false };
});

describe("BellMenu", () => {
  it("marks what is new, lists it with its count and a link, and clears the mark once opened", async () => {
    const view = render(<BellMenu />);
    expect(button()).toHaveAccessibleName("Notifications, 2 new");
    expect(mark()).toBeInTheDocument();
    await userEvent.click(button());
    const menu = screen.getByRole("menu");
    const lines = within(menu).getAllByRole("menuitem");
    expect(lines.map((line) => [line.textContent, line.getAttribute("href")])).toEqual([
      ["Expired products still in stockNew2", "/reports/expired"],
      ["Orders to pickNew1,234", "/picking"],
    ]);
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(mark()).toBeNull();
    view.unmount();

    render(<BellMenu />); // another page load
    expect(mark()).toBeNull();
    expect(button()).toHaveAccessibleName("Notifications");
  });

  it("marks a line again only when its count grows, also after it had gone down", async () => {
    const view = render(<BellMenu />);
    await userEvent.click(button());
    await userEvent.keyboard("{Escape}");
    bell = { data: [{ code: "TO_PICK", count: 1 }], isError: false };
    view.rerender(<BellMenu />);
    expect(mark()).toBeNull();
    bell = { data: [{ code: "EXPIRED", count: 1 }, { code: "TO_PICK", count: 1 }], isError: false };
    view.rerender(<BellMenu />);
    expect(button()).toHaveAccessibleName("Notifications, 1 new");
    await userEvent.click(button());
    expect(screen.getAllByText("New")).toHaveLength(1);
  });

  it("keeps what one user saw apart from the next user of the same browser", async () => {
    const view = render(<BellMenu />);
    await userEvent.click(button());
    view.unmount();
    username = "malee";
    render(<BellMenu />);
    expect(mark()).toBeInTheDocument();
  });

  it("says when nothing waits, when it could not load, and skips a code it does not know", async () => {
    bell = { data: [{ code: "SOMETHING_NEWER", count: 3 }], isError: false };
    const view = render(<BellMenu />);
    expect(mark()).toBeNull();
    await userEvent.click(button());
    expect(screen.getByText("Nothing is waiting")).toBeInTheDocument();
    view.unmount();
    bell = { data: undefined, isError: true };
    render(<BellMenu />);
    await userEvent.click(button());
    expect(screen.getByText("Could not load. Open it again to retry.")).toBeInTheDocument();
  });

  it("still opens when the browser blocks storage", async () => {
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    render(<BellMenu />);
    await userEvent.click(button());
    expect(screen.getByRole("menu")).toBeInTheDocument();
    spy.mockRestore();
  });

  it("knows every code the server sends", () => {
    expect(Object.keys(BELL_LINES).sort()).toEqual([
      "APPROVALS", "BANK_OPEN", "BILLS_OVERDUE", "CHAT_ORDERS", "EXPIRED", "INVOICES_OVERDUE", "LEDGER_WAITING", "LOW_STOCK",
      "NEAR_EXPIRY", "ORDERS_BLOCKED", "PAYMENT_NOTICES", "PAYROLL_FORMS", "SENDS_FAILED", "TO_PACK", "TO_PICK", "TO_SHIP", "TRANSFERS",
    ]);
  });
});
