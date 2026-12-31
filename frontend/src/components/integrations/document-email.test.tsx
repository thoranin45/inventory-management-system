import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";
import { canEmail, splitAddresses } from "@/lib/api/schemas/integrations";

/* I1: "Email" on an issued document, and the Integrations page's email card. */

const me = { id: 1, username: "owner", role: "ADMIN", is_active: true, must_change_password: false };
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: me, logout: vi.fn() }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const emailStatus = {
  mode: "simulate",
  configured: false,
  from_address: null as string | null,
  from_name: null as string | null,
  reply_to: null as string | null,
  host: null as string | null,
  port: 587,
  security: "starttls",
};
const defaults = {
  data: {
    kind: "invoice",
    doc_id: 7,
    number: "INV-2026-000012",
    status: "ISSUED",
    sendable: true,
    party: "customer" as const,
    party_name: "Acme Foods",
    to: ["buyer@example.com"],
    subject: "Invoice INV-2026-000012",
    message: "Dear Acme Foods",
    email: emailStatus,
  },
  isError: false,
  error: null as unknown,
};
const history = { data: [] as Record<string, unknown>[] };
const sendMut = { mutateAsync: vi.fn(), isPending: false };
const testMut = { mutateAsync: vi.fn(), isPending: false };
vi.mock("@/lib/query/integrations", () => ({
  useEmailDefaults: () => defaults,
  useDocumentEmails: () => history,
  useSendDocumentEmail: () => sendMut,
  useSendTestEmail: () => testMut,
}));

import { EmailDocument, EmailSettingsPanel } from "./document-email";

/** as the page of a document opens it */
function Page() {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Email</button>
      <EmailDocument kind="invoice" docId={7} open={open} onOpenChange={setOpen} />
    </>
  );
}

beforeEach(() => {
  me.role = "ADMIN";
  Object.assign(emailStatus, { mode: "simulate", configured: false, from_address: null, from_name: null, host: null });
  defaults.data.sendable = true;
  defaults.isError = false;
  history.data = [];
  toast.success.mockReset();
  sendMut.mutateAsync.mockReset().mockResolvedValue({ id: 1 });
  testMut.mutateAsync.mockReset().mockResolvedValue({ id: 2 });
});

async function openDialog() {
  const user = userEvent.setup();
  render(<Page />);
  await user.click(screen.getByRole("button", { name: "Email" }));
  return { user, dialog: await screen.findByRole("dialog", { name: "Email INV-2026-000012" }) };
}

describe("EmailDocument", () => {
  it("starts from the customer's address and sends a parsed request (test system)", async () => {
    const { user, dialog } = await openDialog();
    expect(within(dialog).getByLabelText("To")).toHaveValue("buyer@example.com");
    expect(within(dialog).getByLabelText("Subject")).toHaveValue("Invoice INV-2026-000012");
    expect(within(dialog).getByTestId("email-note")).toHaveTextContent("never sent");
    expect(within(dialog).getByText("Attached: INV-2026-000012.pdf")).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("To"), "; boss@example.com buyer@EXAMPLE.com");
    await user.type(within(dialog).getByLabelText("Cc"), "acc@example.com");
    await user.click(within(dialog).getByRole("button", { name: "Send email" }));
    await waitFor(() =>
      expect(sendMut.mutateAsync).toHaveBeenCalledWith({
        kind: "invoice",
        doc_id: 7,
        to: ["buyer@example.com", "boss@example.com"],
        cc: ["acc@example.com"],
        subject: "Invoice INV-2026-000012",
        message: "Dear Acme Foods",
      }),
    );
    expect(toast.success).toHaveBeenCalledWith("Test mode: the email was built with its PDF but not sent.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("checks the addresses before anything is sent", async () => {
    const { user, dialog } = await openDialog();
    const to = within(dialog).getByLabelText("To");
    await user.clear(to);
    await user.click(within(dialog).getByRole("button", { name: "Send email" }));
    expect(within(dialog).getByText("Add at least one recipient.")).toBeInTheDocument();
    await user.type(to, "buyer@example");
    await user.click(within(dialog).getByRole("button", { name: "Send email" }));
    expect(within(dialog).getByText("One of the addresses is not a valid email address.")).toBeInTheDocument();
    await user.clear(to);
    await user.type(to, Array.from({ length: 6 }, (_, i) => `u${i}@example.com`).join(","));
    await user.click(within(dialog).getByRole("button", { name: "Send email" }));
    expect(within(dialog).getByText("At most 5 addresses.")).toBeInTheDocument();
    expect(sendMut.mutateAsync).not.toHaveBeenCalled();
  });

  it.each([
    ["off", true, true, "Sending is turned off on this server"],
    ["live", false, true, "Email is not set up on this server yet"],
    ["live", true, false, "Only an issued document that is not voided"],
  ])("explains and blocks sending (mode %s, set up %s, sendable %s)", async (mode, configured, sendable, text) => {
    Object.assign(emailStatus, { mode, configured });
    defaults.data.sendable = sendable;
    const { dialog } = await openDialog();
    expect(within(dialog).getByTestId("email-note")).toHaveTextContent(text);
    expect(within(dialog).getByRole("button", { name: "Send email" })).toBeDisabled();
  });

  it("names the sender when sending is on", async () => {
    Object.assign(emailStatus, { mode: "live", configured: true, from_address: "ims@example.com" });
    const { user, dialog } = await openDialog();
    expect(within(dialog).getByTestId("email-note")).toHaveTextContent("Sent from ims@example.com.");
    await user.click(within(dialog).getByRole("button", { name: "Send email" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Email queued. It goes out within a minute."));
  });

  it("translates a refusal from the server", async () => {
    sendMut.mutateAsync.mockRejectedValue(
      new ApiError({
        kind: "conflict",
        status: 409,
        message: "This invoice is VOID; only an issued one that is not voided can be emailed",
        requestId: "req-1",
      }),
    );
    const { user, dialog } = await openDialog();
    await user.click(within(dialog).getByRole("button", { name: "Send email" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Only an issued document that is not voided can be emailed.");
    expect(within(dialog).getByRole("alert")).toHaveTextContent("req-1");
  });

  it("lists what was sent before, with failures", async () => {
    history.data = [
      { id: 3, event_type: "email.document", to: ["buyer@example.com"], cc: ["acc@example.com"], status: "SENT", attempts: 1,
        created_at: "2026-12-19T03:00:00Z", sent_at: "2026-12-19T03:00:05Z", last_error: null },
      { id: 4, event_type: "email.document", to: ["old@example.com"], cc: [], status: "DEAD", attempts: 1,
        created_at: "2026-12-18T03:00:00Z", sent_at: null, last_error: "The SMTP server refused 1 recipient(s)" },
    ];
    const { dialog } = await openDialog();
    const list = within(dialog).getByRole("region", { name: "Sent before" });
    expect(list).toHaveTextContent("buyer@example.com, acc@example.com");
    expect(list).toHaveTextContent("The SMTP server refused 1 recipient(s)");
  });
});

describe("EmailSettingsPanel", () => {
  it("shows the server's settings and sends a test email", async () => {
    Object.assign(emailStatus, {
      mode: "live", configured: true, from_address: "ims@example.com", from_name: "Akkrathara", host: "smtp.example.com",
    });
    const user = userEvent.setup();
    render(<EmailSettingsPanel email={emailStatus} />);
    expect(screen.getByText("Set up")).toBeInTheDocument();
    expect(screen.getByText("Akkrathara <ims@example.com>")).toBeInTheDocument();
    expect(screen.getByText("smtp.example.com:587 · starttls")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Send test" }));
    expect(screen.getByText("Add at least one recipient.")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Send a test email to"), " me@example.com ");
    await user.click(screen.getByRole("button", { name: "Send test" }));
    await waitFor(() => expect(testMut.mutateAsync).toHaveBeenCalledWith("me@example.com"));
    expect(screen.getByLabelText("Send a test email to")).toHaveValue("");
  });

  it("explains what is missing and blocks the test", () => {
    render(<EmailSettingsPanel email={{ ...emailStatus, mode: "off" }} />);
    expect(screen.getByText("Not set up")).toBeInTheDocument();
    expect(screen.getByText(/SMTP_HOST, SMTP_PORT/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send test" })).toBeDisabled();
  });
});

describe("email helpers", () => {
  it("splits addresses on commas, semicolons and new lines, without duplicates", () => {
    expect(splitAddresses(" a@x.co,b@x.co;\nA@X.CO  c@x.co ")).toEqual(["a@x.co", "b@x.co", "c@x.co"]);
  });

  it("offers email only for issued, not voided documents", () => {
    expect(canEmail("invoice", "ISSUED")).toBe(true);
    expect(canEmail("invoice", "DRAFT")).toBe(false);
    expect(canEmail("invoice", "VOID")).toBe(false);
    expect(canEmail("quotation", "CONVERTED")).toBe(true);
    expect(canEmail("purchase_order", "CONFIRMED")).toBe(true);
    expect(canEmail("purchase_order", "CANCELLED")).toBe(false);
    expect(canEmail("payment_voucher", undefined)).toBe(false);
  });
});
