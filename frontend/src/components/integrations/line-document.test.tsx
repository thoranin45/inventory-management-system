import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";
import { canSendLine } from "@/lib/api/schemas/integrations";

/* I2: "LINE" on an issued customer document, the customer's LINE link, and the Integrations page's LINE card. */

const me = { id: 1, username: "owner", role: "ADMIN", is_active: true, must_change_password: false };
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: me, logout: vi.fn() }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const lineStatus = {
  mode: "simulate",
  configured: true,
  oa_basic_id: "@ims1234" as string | null,
  add_friend_url: "https://line.me/R/ti/p/%40ims1234" as string | null,
  public_base_url: "https://shop.example.com" as string | null,
  webhook_url: "https://shop.example.com/api/line/webhook" as string | null,
  document_link_days: 14,
  link_code_days: 7,
};
const defaults = {
  data: {
    kind: "invoice",
    doc_id: 7,
    number: "INV-2026-000012",
    status: "ISSUED",
    sendable: true,
    customer_id: 3,
    customer_name: "คุณสมศรี",
    customer_line_status: "LINKED" as "NONE" | "LINKED" | "BLOCKED",
    preview: "ใบแจ้งหนี้ เลขที่ INV-2026-000012\nยอดชำระ 1,000.00 บาท\n\nเปิดเอกสาร:\nhttps://shop.example.com/d/…",
    line: lineStatus,
  },
  isError: false,
  error: null as unknown,
};
const history = { data: [] as Record<string, unknown>[] };
const links = { data: [] as Record<string, unknown>[] };
const customerLine = {
  data: {
    customer_id: 3,
    status: "NONE" as "NONE" | "LINKED" | "BLOCKED",
    linked_at: null as string | null,
    unfollowed_at: null as string | null,
    open_code_expires_at: null as string | null,
    line: lineStatus,
  },
  isError: false,
  error: null as unknown,
};
const sendMut = { mutateAsync: vi.fn(), isPending: false };
const revokeMut = { mutateAsync: vi.fn(), isPending: false };
const codeMut = { mutateAsync: vi.fn(), isPending: false };
const unlinkMut = { mutateAsync: vi.fn(), isPending: false };
const unlinkFacebook = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }));
vi.mock("@/lib/query/integrations", () => ({
  useLineDefaults: () => defaults,
  useLineMessages: () => history,
  useDocumentLinks: () => links,
  useSendLineDocument: () => sendMut,
  useRevokeDocumentLink: () => revokeMut,
  useCustomerLine: () => customerLine,
  useCreateLineLinkCode: () => codeMut,
  useRemoveLineLink: () => unlinkMut,
  useRemoveMessengerLink: () => unlinkFacebook,
}));

import { CustomerLinePanel } from "./customer-line";
import { LineDocument, LineSettingsPanel, MessengerSettingsPanel } from "./line-document";

beforeEach(() => {
  me.role = "ADMIN";
  Object.assign(lineStatus, {
    mode: "simulate", configured: true, oa_basic_id: "@ims1234", public_base_url: "https://shop.example.com",
    add_friend_url: "https://line.me/R/ti/p/%40ims1234", webhook_url: "https://shop.example.com/api/line/webhook",
  });
  defaults.data.sendable = true;
  defaults.data.customer_line_status = "LINKED";
  defaults.isError = false;
  history.data = [];
  links.data = [];
  Object.assign(customerLine.data, { status: "NONE", linked_at: null, open_code_expires_at: null, messenger: undefined });
  toast.success.mockReset();
  for (const m of [sendMut, revokeMut, codeMut, unlinkMut]) m.mutateAsync.mockReset().mockResolvedValue({ id: 1 });
});

/** As a document page opens it: closing is up to the page. */
function OpenLineDocument() {
  const [open, setOpen] = React.useState(true);
  return <LineDocument kind="invoice" docId={7} open={open} onOpenChange={setOpen} />;
}

async function openDialog() {
  const user = userEvent.setup();
  render(<OpenLineDocument />);
  return { user, dialog: await screen.findByRole("dialog", { name: "Send INV-2026-000012 through LINE" }) };
}

describe("LineDocument", () => {
  it("is not offered to warehouse staff", () => {
    me.role = "WAREHOUSE";
    render(<OpenLineDocument />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows what the customer will see and sends the note (test system)", async () => {
    const { user, dialog } = await openDialog();
    expect(within(dialog).getByText("คุณสมศรี")).toBeInTheDocument();
    expect(within(dialog).getByTestId("line-note")).toHaveTextContent("never sent to LINE");
    expect(within(dialog).getByText(/The link works for 14 days/)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Note above the details (optional)"), "  ขอบคุณครับ ");
    expect(within(dialog).getByTestId("line-preview").textContent).toMatch(/^ขอบคุณครับ\n\nใบแจ้งหนี้ เลขที่ INV-2026-000012/);
    await user.click(within(dialog).getByRole("button", { name: "Send through LINE" }));
    await waitFor(() => expect(sendMut.mutateAsync).toHaveBeenCalledWith({ kind: "invoice", doc_id: 7, note: "ขอบคุณครับ" }));
    expect(toast.success).toHaveBeenCalledWith("Test mode: the message and link were built but not sent to LINE.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("sends no note when it is left empty, and names the OA when live", async () => {
    Object.assign(lineStatus, { mode: "live" });
    const { user, dialog } = await openDialog();
    expect(within(dialog).getByTestId("line-note")).toHaveTextContent("Sent from the LINE OA @ims1234.");
    await user.click(within(dialog).getByRole("button", { name: "Send through LINE" }));
    await waitFor(() => expect(sendMut.mutateAsync).toHaveBeenCalledWith({ kind: "invoice", doc_id: 7, note: null }));
    expect(toast.success).toHaveBeenCalledWith("Queued. It goes out within a minute.");
  });

  it.each([
    [{ mode: "off" }, "LINKED", true, "Sending is turned off on this server"],
    [{ mode: "live", configured: false }, "LINKED", true, "LINE is not set up on this server yet"],
    [{ public_base_url: null }, "LINKED", true, "PUBLIC_BASE_URL"],
    [{}, "NONE", true, "คุณสมศรี has not linked LINE yet"],
    [{}, "BLOCKED", true, "คุณสมศรี blocked or removed the shop's LINE account"],
    [{}, "LINKED", false, "Only an issued document that is not voided"],
  ] as const)("explains and blocks sending (%o, %s, sendable %s)", async (change, linkStatus, sendable, text) => {
    Object.assign(lineStatus, change);
    defaults.data.customer_line_status = linkStatus;
    defaults.data.sendable = sendable;
    const { dialog } = await openDialog();
    expect(within(dialog).getByTestId("line-note")).toHaveTextContent(text);
    expect(within(dialog).getByRole("button", { name: "Send through LINE" })).toBeDisabled();
  });

  it("refuses a note that is too long", async () => {
    const { user, dialog } = await openDialog();
    const note = within(dialog).getByLabelText("Note above the details (optional)");
    await user.click(note);
    await user.paste("x".repeat(1001));
    await user.click(within(dialog).getByRole("button", { name: "Send through LINE" }));
    expect(within(dialog).getByText("The note is longer than 1,000 characters.")).toBeInTheDocument();
    expect(sendMut.mutateAsync).not.toHaveBeenCalled();
  });

  it("translates a refusal from the server", async () => {
    sendMut.mutateAsync.mockRejectedValue(
      new ApiError({ kind: "conflict", status: 409, message: "This customer has not linked LINE yet", requestId: "req-9" }),
    );
    const { user, dialog } = await openDialog();
    await user.click(within(dialog).getByRole("button", { name: "Send through LINE" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("This customer has not linked LINE yet.");
    expect(within(dialog).getByRole("alert")).toHaveTextContent("req-9");
  });

  it("lists what was sent and the links, and cancels a working link", async () => {
    history.data = [
      { id: 3, event_type: "line.document", customer_name: "คุณสมศรี", status: "DEAD", attempts: 1,
        created_at: "2026-12-19T03:00:00Z", sent_at: null, last_error: "The LINE OA used up this month's message quota" },
    ];
    links.data = [
      { id: 11, kind: "invoice", doc_id: 7, state: "ACTIVE", expires_at: "2027-01-02T03:00:00Z", open_count: 2 },
      { id: 10, kind: "invoice", doc_id: 7, state: "REVOKED", expires_at: "2026-12-30T03:00:00Z", open_count: 0 },
    ];
    const { user, dialog } = await openDialog();
    expect(within(dialog).getByRole("region", { name: "Sent before" })).toHaveTextContent("used up this month's message quota");
    const list = within(dialog).getByRole("region", { name: "Document links" });
    expect(list).toHaveTextContent("Working");
    expect(list).toHaveTextContent("Opened 2 times");
    expect(list).toHaveTextContent("Cancelled");
    const cancel = within(list).getAllByRole("button", { name: "Cancel link" });
    expect(cancel).toHaveLength(1);
    await user.click(cancel[0]);
    await waitFor(() => expect(revokeMut.mutateAsync).toHaveBeenCalledWith(11));
    expect(toast.success).toHaveBeenCalledWith("Link cancelled. It no longer opens.");
  });
});

describe("CustomerLinePanel", () => {
  it("is not shown to warehouse staff", () => {
    me.role = "WAREHOUSE";
    render(<CustomerLinePanel customerId={3} customerName="คุณสมศรี" />);
    expect(screen.queryByRole("region", { name: "LINE" })).toBeNull();
  });

  it("makes a one-time code with the add-friend link", async () => {
    codeMut.mutateAsync.mockResolvedValue({
      customer_id: 3, code: "IMS-7K3P-Q9XD", expires_at: "2026-12-26T10:00:00Z", line: lineStatus,
    });
    const user = userEvent.setup();
    render(<CustomerLinePanel customerId={3} customerName="คุณสมศรี" />);
    const panel = screen.getByRole("region", { name: "LINE" });
    expect(panel).toHaveTextContent("Not linked");
    await user.click(within(panel).getByRole("button", { name: "Make a link code" }));
    await waitFor(() => expect(codeMut.mutateAsync).toHaveBeenCalledWith(3));
    const code = await within(panel).findByTestId("line-code");
    expect(code).toHaveTextContent("Ask the customer to add @ims1234 on LINE");
    expect(code).toHaveTextContent("IMS-7K3P-Q9XD");
    expect(within(code).getByRole("link", { name: "Add-friend link" })).toHaveAttribute("href", "https://line.me/R/ti/p/%40ims1234");
    expect(within(panel).getByRole("button", { name: "Make a new code" })).toBeInTheDocument();
  });

  it("has no code for the walk-in customer", () => {
    Object.assign(customerLine.data, { can_link: false });
    render(<CustomerLinePanel customerId={3} customerName="ลูกค้าทั่วไป" />);
    expect(screen.getByText(/would see other people's bills/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    Object.assign(customerLine.data, { can_link: true });
  });

  it("asks before unlinking a linked customer", async () => {
    Object.assign(customerLine.data, { status: "LINKED", linked_at: "2026-12-19T03:00:00Z" });
    const user = userEvent.setup();
    render(<CustomerLinePanel customerId={3} customerName="คุณสมศรี" />);
    const panel = screen.getByRole("region", { name: "LINE" });
    expect(panel).toHaveTextContent("Linked");
    await user.click(within(panel).getByRole("button", { name: "Unlink LINE" }));
    expect(panel).toHaveTextContent("Unlink คุณสมศรี from LINE?");
    expect(unlinkMut.mutateAsync).not.toHaveBeenCalled();
    await user.click(within(panel).getByRole("button", { name: "Unlink LINE" }));
    await waitFor(() => expect(unlinkMut.mutateAsync).toHaveBeenCalledWith(3));
    expect(toast.success).toHaveBeenCalledWith("LINE unlinked.");
  });

  it("explains a blocked customer, an earlier code and a server without LINE", () => {
    Object.assign(customerLine.data, { status: "BLOCKED", linked_at: "2026-12-19T03:00:00Z" });
    Object.assign(lineStatus, { configured: false });
    const { unmount } = render(<CustomerLinePanel customerId={3} customerName="คุณสมศรี" />);
    expect(screen.getByText(/blocked or removed the shop's LINE account/)).toBeInTheDocument();
    expect(screen.getByText(/LINE is not set up on this server yet/)).toBeInTheDocument();
    unmount();
    Object.assign(customerLine.data, { status: "NONE", open_code_expires_at: "2026-12-26T10:00:00Z" });
    render(<CustomerLinePanel customerId={3} customerName="คุณสมศรี" />);
    expect(screen.getByText(/A code made earlier works until/)).toBeInTheDocument();
  });
});

describe("the customer's Facebook account", () => {
  const messenger = { configured: true, status: "LINKED", linked_at: "2026-12-30T03:00:00Z", name: "Som Tam" };
  const panel = () => within(screen.getByRole("group", { name: "Facebook Messenger" }));

  it("asks before unlinking", async () => {
    Object.assign(customerLine.data, { messenger });
    unlinkFacebook.mutate.mockReset();
    const user = userEvent.setup();
    render(<CustomerLinePanel customerId={3} customerName="คุณสมศรี" />);
    expect(panel().getByText("Som Tam")).toBeInTheDocument();
    await user.click(panel().getByRole("button", { name: "Unlink Facebook" }));
    expect(panel().getByText(/can no longer open their bills/)).toBeInTheDocument();
    expect(unlinkFacebook.mutate).not.toHaveBeenCalled();
    await user.click(panel().getByRole("button", { name: "Unlink Facebook" }));
    expect(unlinkFacebook.mutate).toHaveBeenCalledWith(3, expect.anything());
  });

  it("says how to link one, and is not there on a server without Messenger", () => {
    Object.assign(customerLine.data, { messenger: { ...messenger, status: "NONE", linked_at: null, name: null } });
    const { unmount } = render(<CustomerLinePanel customerId={3} customerName="คุณสมศรี" />);
    expect(panel().getByText(/of an order from Messenger/)).toBeInTheDocument();
    unmount();
    Object.assign(customerLine.data, { messenger: { ...messenger, status: "NONE", configured: false } });
    render(<CustomerLinePanel customerId={3} customerName="คุณสมศรี" />);
    expect(screen.queryByRole("group", { name: "Facebook Messenger" })).toBeNull();
  });
});

describe("MessengerSettingsPanel", () => {
  const ready = { mode: "live", configured: true, page_id: "1234", webhook_url: "https://shop.example.com/api/messenger/webhook", templates_approved: false };

  it("shows the Page, the address for Meta, and whether the approved messages are in use", () => {
    render(<MessengerSettingsPanel messenger={ready} />);
    expect(screen.getByRole("link", { name: "1234" })).toHaveAttribute("href", "https://www.facebook.com/1234");
    expect(screen.getByText(ready.webhook_url)).toBeInTheDocument();
    expect(screen.getByText("Not in use yet")).toBeInTheDocument();
    expect(screen.queryByText(/MESSENGER_PAGE_ID/)).toBeNull();
  });

  it("says what to set when Messenger is not set up", () => {
    render(<MessengerSettingsPanel messenger={{ ...ready, configured: false, page_id: null, webhook_url: null }} />);
    expect(screen.getByText("Not set up")).toBeInTheDocument();
    expect(screen.getByText(/MESSENGER_PAGE_ID, MESSENGER_PAGE_ACCESS_TOKEN/)).toBeInTheDocument();
  });
});

describe("LineSettingsPanel", () => {
  it("shows the OA, the webhook address to paste into LINE and the link lifetime", () => {
    render(<LineSettingsPanel line={lineStatus} />);
    expect(screen.getByText("LINE Official Account")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "@ims1234" })).toHaveAttribute("href", "https://line.me/R/ti/p/%40ims1234");
    expect(screen.getByText("https://shop.example.com/api/line/webhook")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy the webhook URL" })).toBeInTheDocument();
    expect(screen.getByText("14 days")).toBeInTheDocument();
    expect(screen.queryByText(/LINE_CHANNEL_SECRET/)).toBeNull();
  });

  it("says what to set when LINE is not set up", () => {
    render(<LineSettingsPanel line={{ ...lineStatus, configured: false, webhook_url: null, public_base_url: null }} />);
    expect(screen.getByText("Not set up")).toBeInTheDocument();
    expect(screen.getByText(/LINE_CHANNEL_SECRET, LINE_CHANNEL_ACCESS_TOKEN/)).toBeInTheDocument();
  });
});

describe("LINE helpers", () => {
  it("offers LINE only for issued customer documents", () => {
    expect(canSendLine("invoice", "ISSUED")).toBe(true);
    expect(canSendLine("invoice", "VOID")).toBe(false);
    expect(canSendLine("quotation", "ACCEPTED")).toBe(true);
    expect(canSendLine("purchase_order", "CONFIRMED")).toBe(false);
    expect(canSendLine("payment_voucher", "ISSUED")).toBe(false);
  });
});
