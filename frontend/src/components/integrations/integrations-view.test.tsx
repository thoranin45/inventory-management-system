import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";

const me = { id: 1, username: "owner", role: "ADMIN", is_active: true, must_change_password: false };
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: me, logout: vi.fn() }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const EVENTS = [
  "invoice.issued",
  "invoice.voided",
  "payment_receipt.issued",
  "payment_receipt.voided",
  "sales_order.confirmed",
  "sales_order.shipped",
];

const hooks = {
  n8n: {
    id: 1,
    name: "n8n",
    url: "https://n8n.example.com/webhook/ims",
    event_types: ["invoice.issued", "payment_receipt.issued"],
    is_active: true,
    secret_version: 1,
    created_at: "2026-12-19T03:00:00Z",
    updated_at: null,
    pending_count: 2,
    dead_count: 1,
  },
  books: {
    id: 2,
    name: "books",
    url: "https://books.example.com/in",
    event_types: ["sales_order.shipped"],
    is_active: false,
    secret_version: 3,
    created_at: "2026-12-19T03:05:00Z",
    updated_at: null,
    pending_count: 0,
    dead_count: 0,
  },
};

function message(id: number, status: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    channel: "webhook",
    event_type: "invoice.issued",
    event_id: `00000000-0000-4000-8000-00000000000${id}`,
    webhook_id: 1,
    webhook_name: "n8n",
    status,
    attempts: 1,
    next_attempt_at: null,
    last_status_code: null,
    last_error: null,
    created_at: "2026-12-19T03:10:00Z",
    sent_at: null,
    payload: {},
    ...extra,
  };
}

const status = { data: { outbound_mode: "simulate", event_types: EVENTS, max_attempts: 8, signature_header: "X-IMS-Signature" } };
const webhooks = { data: [hooks.n8n, hooks.books], isLoading: false, error: null, refetch: vi.fn() };
const outboxCalls: { page: number; status?: string }[] = [];
const outbox = {
  data: {
    items: [
      message(11, "SIMULATED", { sent_at: "2026-12-19T03:10:05Z" }),
      message(12, "DEAD", { attempts: 8, last_error: "HTTP 500" }),
      message(13, "PENDING", { last_error: "No answer within 10 s", next_attempt_at: "2026-12-19T03:20:00Z" }),
    ],
    pagination: { page: 1, page_size: 20, total_items: 3, total_pages: 1 },
  },
  isLoading: false,
  isFetching: false,
  error: null,
  refetch: vi.fn(),
};
const mut = () => ({ mutateAsync: vi.fn(), isPending: false });
const createMut = mut();
const updateMut = mut();
const rotateMut = mut();
const deleteMut = mut();
const testMut = mut();
const retryMut = mut();
const sendTestMut = mut();
vi.mock("@/lib/query/integrations", () => ({
  useIntegrationStatus: () => status,
  useWebhooks: () => webhooks,
  useOutbox: (params: { page: number; status?: string }) => {
    outboxCalls.push(params);
    return outbox;
  },
  useCreateWebhook: () => createMut,
  useUpdateWebhook: () => updateMut,
  useRotateWebhookSecret: () => rotateMut,
  useDeleteWebhook: () => deleteMut,
  useTestWebhook: () => testMut,
  useRetryOutboxMessage: () => retryMut,
  useSendTestEmail: () => sendTestMut,
}));
vi.mock("./api-keys-panel", () => ({ ApiKeysPanel: () => null }));

import { IntegrationsView } from "./integrations-view";

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(() => {
  me.role = "ADMIN";
  status.data.outbound_mode = "simulate";
  outboxCalls.length = 0;
  toast.success.mockReset();
  toast.error.mockReset();
  createMut.mutateAsync.mockReset().mockResolvedValue({ endpoint: { ...hooks.n8n, id: 9, name: "accounting" }, secret: "whsec_abc123" });
  updateMut.mutateAsync.mockReset().mockResolvedValue(hooks.n8n);
  rotateMut.mutateAsync.mockReset().mockResolvedValue({ endpoint: { ...hooks.n8n, secret_version: 2 }, secret: "whsec_rotated" });
  deleteMut.mutateAsync.mockReset().mockResolvedValue({ id: 1, deleted: true });
  testMut.mutateAsync.mockReset().mockResolvedValue(message(20, "PENDING"));
  retryMut.mutateAsync.mockReset().mockResolvedValue(message(12, "PENDING"));
});

function webhookRow(name: string) {
  return screen.getByText(name, { selector: "span.font-semibold" }).closest("tr") as HTMLElement;
}

function logRow(id: number) {
  return screen.getByText(`#${id}`).closest("tr") as HTMLElement;
}

describe("IntegrationsView (I0)", () => {
  it("shows the server's sending mode in words", () => {
    const { rerender } = render(<IntegrationsView />);
    expect(screen.getByText("Test mode: nothing is really sent")).toBeInTheDocument();
    status.data.outbound_mode = "off";
    rerender(<IntegrationsView />);
    expect(screen.getByText("Sending is off on this server")).toBeInTheDocument();
    status.data.outbound_mode = "live";
    rerender(<IntegrationsView />);
    expect(screen.getByText("Sending is on")).toBeInTheDocument();
  });

  it("lists each webhook with its address, events, state and queue", () => {
    render(<IntegrationsView />);
    const n8n = webhookRow("n8n");
    expect(within(n8n).getByText("https://n8n.example.com/webhook/ims")).toBeInTheDocument();
    expect(within(n8n).getByText("Invoice issued")).toBeInTheDocument();
    expect(within(n8n).getByText("Payment received")).toBeInTheDocument();
    expect(within(n8n).getByText("On")).toBeInTheDocument();
    expect(within(n8n).getByText("2 waiting")).toBeInTheDocument();
    expect(within(n8n).getByText("1 failed")).toBeInTheDocument();

    const books = webhookRow("books");
    expect(within(books).getByText("Off")).toBeInTheDocument();
    expect(within(books).getByText("0 waiting")).toBeInTheDocument();
    expect(within(books).queryByText(/failed/)).toBeNull();
  });

  it("checks the form before sending, then shows the new secret once", async () => {
    const user = userEvent.setup();
    render(<IntegrationsView />);
    await user.click(screen.getByRole("button", { name: "Add webhook" }));
    const dialog = await screen.findByRole("dialog", { name: "Add webhook" });
    await user.click(within(dialog).getByRole("button", { name: "Add webhook" }));
    expect(within(dialog).getByText("A name is required")).toBeInTheDocument();
    expect(within(dialog).getByText("The address must start with http:// or https:// and name a host")).toBeInTheDocument();
    expect(within(dialog).getByText("Choose at least one event")).toBeInTheDocument();
    expect(createMut.mutateAsync).not.toHaveBeenCalled();

    await user.type(within(dialog).getByLabelText("Name"), "  accounting ");
    await user.type(within(dialog).getByLabelText("Address (URL)"), "https://user:password@books.example.com/in");
    await user.click(within(dialog).getByRole("checkbox", { name: /Sales order shipped/ }));
    await user.click(within(dialog).getByRole("button", { name: "Add webhook" }));
    expect(within(dialog).getByText("The address must start with http:// or https:// and name a host")).toBeInTheDocument();

    await user.clear(within(dialog).getByLabelText("Address (URL)"));
    await user.type(within(dialog).getByLabelText("Address (URL)"), "https://books.example.com/in");
    await user.click(within(dialog).getByRole("button", { name: "Add webhook" }));
    await waitFor(() =>
      expect(createMut.mutateAsync).toHaveBeenCalledWith({
        name: "accounting",
        url: "https://books.example.com/in",
        event_types: ["sales_order.shipped"],
      }),
    );

    const secret = await screen.findByRole("dialog", { name: "accounting is ready: copy its secret" });
    expect((within(secret).getByLabelText("Signing secret") as HTMLInputElement).value).toBe("whsec_abc123");
    await user.click(within(secret).getByRole("button", { name: "I have copied it" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("replaces a secret after confirming and shows the new one", async () => {
    const user = userEvent.setup();
    render(<IntegrationsView />);
    await user.click(within(webhookRow("n8n")).getByRole("button", { name: "Actions for n8n" }));
    await user.click(await screen.findByRole("menuitem", { name: "Replace secret" }));
    const confirm = await screen.findByRole("dialog", { name: "Replace the secret of n8n?" });
    await user.click(within(confirm).getByRole("button", { name: "Replace secret" }));
    await waitFor(() => expect(rotateMut.mutateAsync).toHaveBeenCalledWith(1));
    const secret = await screen.findByRole("dialog", { name: "New secret: copy it now" });
    expect((within(secret).getByLabelText("Signing secret") as HTMLInputElement).value).toBe("whsec_rotated");
  });

  it("turns a webhook off from its menu, and cannot send a test to one that is off", async () => {
    const user = userEvent.setup();
    render(<IntegrationsView />);
    await user.click(within(webhookRow("n8n")).getByRole("button", { name: "Actions for n8n" }));
    await user.click(await screen.findByRole("menuitem", { name: "Turn off" }));
    await waitFor(() => expect(updateMut.mutateAsync).toHaveBeenCalledWith({ id: 1, changes: { is_active: false } }));
    expect(toast.success).toHaveBeenCalledWith("n8n is off; its queued events were cancelled");

    await user.click(within(webhookRow("books")).getByRole("button", { name: "Actions for books" }));
    const sendTest = await screen.findByRole("menuitem", { name: "Send a test event" });
    expect(sendTest).toHaveAttribute("data-disabled");
    expect(screen.getByRole("menuitem", { name: "Turn on" })).toBeInTheDocument();
  });

  it("deletes a webhook after confirming", async () => {
    const user = userEvent.setup();
    render(<IntegrationsView />);
    await user.click(within(webhookRow("books")).getByRole("button", { name: "Actions for books" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete books?" });
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deleteMut.mutateAsync).toHaveBeenCalledWith(2));
    expect(toast.success).toHaveBeenCalledWith("books deleted");
  });

  it("shows the delivery log with status in words and a retry only for failed or cancelled", async () => {
    const user = userEvent.setup();
    render(<IntegrationsView />);
    expect(within(logRow(11)).getByText("Simulated")).toBeInTheDocument();
    expect(within(logRow(11)).queryByRole("button", { name: "Send again" })).toBeNull();
    expect(within(logRow(13)).getByText("Waiting")).toBeInTheDocument();
    expect(within(logRow(13)).getByText(/No answer within 10 s · next try/)).toBeInTheDocument();
    expect(within(logRow(13)).queryByRole("button", { name: "Send again" })).toBeNull();

    const dead = logRow(12);
    expect(within(dead).getByText("Failed")).toBeInTheDocument();
    expect(within(dead).getByText("HTTP 500")).toBeInTheDocument();
    await user.click(within(dead).getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(retryMut.mutateAsync).toHaveBeenCalledWith(12));
    expect(toast.success).toHaveBeenCalledWith("Queued again");
  });

  it("translates a known server refusal", async () => {
    retryMut.mutateAsync.mockRejectedValue(new ApiError({ status: 409, message: "Turn the webhook on before retrying" }));
    const user = userEvent.setup();
    render(<IntegrationsView />);
    await user.click(within(logRow(12)).getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Turn the webhook on first."));
  });

  it("filters the log by status and starts again from page 1", async () => {
    const user = userEvent.setup();
    render(<IntegrationsView />);
    expect(outboxCalls.at(-1)).toEqual({ page: 1, status: undefined });
    const strip = screen.getByRole("tablist", { name: "Filter by status" });
    await user.click(within(strip).getByRole("tab", { name: "Failed" }));
    expect(outboxCalls.at(-1)).toEqual({ page: 1, status: "DEAD" });
  });

  it("I1: shows the email card and an email's recipients in the log", () => {
    const saved = outbox.data.items;
    outbox.data.items = [
      message(21, "SIMULATED", {
        channel: "email",
        event_type: "email.document",
        webhook_id: null,
        webhook_name: null,
        payload: { kind: "invoice", doc_id: 7, to: ["buyer@example.com", "acc@example.com"] },
      }),
    ];
    const withEmail = status.data as typeof status.data & { email?: unknown };
    withEmail.email = { mode: "simulate", configured: false, from_address: null, host: null, port: 587, security: "starttls" };
    try {
      render(<IntegrationsView />);
      expect(screen.getByRole("heading", { name: "Email (SMTP)" })).toBeInTheDocument();
      expect(screen.getAllByText("Document email").length).toBeGreaterThan(0);
      expect(screen.getAllByText("buyer@example.com, acc@example.com").length).toBeGreaterThan(0);
    } finally {
      outbox.data.items = saved;
      delete withEmail.email;
    }
  });

  it("warehouse staff see an admins-only notice", () => {
    me.role = "WAREHOUSE";
    render(<IntegrationsView />);
    expect(screen.getByText("Admins only")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add webhook" })).toBeNull();
    expect(screen.queryByText("Delivery log")).toBeNull();
  });
});
