import { beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";
import type { HistoryEvent } from "@/lib/api/schemas/document-trail";
import { resetTrail } from "@/lib/doc-trail";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));
const me = { id: 1, username: "admin1", role: "ADMIN" };
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: me }) }));
let history: HistoryEvent[] = [];
vi.mock("@/lib/query/document-trail", () => ({
  useDocumentTrail: () => ({ data: { links: [], history }, isLoading: false, isError: false }),
  useAddNote: () => ({ mutate: vi.fn(), isPending: false }),
}));

const BASE_REQUEST = {
  id: 42,
  reference_number: "ADJ-000042",
  status: "PENDING" as string,
  product: { id: 5, sku: "WH-COFFEE", product_name: "Coffee 1kg" },
  warehouse: { id: 1, warehouse_code: "MAIN", warehouse_name: "Main Warehouse" },
  location: { id: 1, location_code: "DEFAULT", location_name: "Default Location" },
  observed_quantity: "10.000",
  requested_quantity: "8.000",
  reason_code: "CYCLE_COUNT_VARIANCE",
  notes: null as string | null,
  requested_by: { id: 2, username: "warehouse1" },
  reviewed_by: null as { id: number; username: string } | null,
  rejection_reason: null as string | null,
  created_at: "2026-01-01T10:00:00Z",
  reviewed_at: null as string | null,
  completed_at: null as string | null,
  history: [{ action: "CREATE_ADJUSTMENT_REQUEST", actor: "warehouse1", at: "2026-01-01T10:00:00Z", detail: "PENDING" }] as {
    action: string; actor: string; at: string; detail: string;
  }[],
};

const refetch = vi.fn();
const approveMutate = vi.fn();
const rejectMutate = vi.fn();
const cancelMutate = vi.fn();
let requestData = { ...BASE_REQUEST };

vi.mock("@/lib/query/stock-adjustment-requests", () => ({
  useStockAdjustmentRequest: () => ({ data: requestData, isError: false, error: undefined, refetch }),
  useApproveStockAdjustmentRequest: () => ({ mutateAsync: approveMutate }),
  useRejectStockAdjustmentRequest: () => ({ mutateAsync: rejectMutate }),
  useCancelStockAdjustmentRequest: () => ({ mutateAsync: cancelMutate }),
}));

vi.mock("@/components/documents/attachments", () => ({
  AttachmentsSection: ({ type, id, status }: { type: string; id: number; status: string }) => <div data-testid="files">{`${type} ${id} ${status}`}</div>,
}));

import { AdjustmentRequestPage } from "./request-page";
import { LanguageProvider } from "@/lib/i18n/client";

const event = (over: Partial<HistoryEvent>): HistoryEvent => ({
  id: 1, at: "2026-01-01T10:00:00Z", username: "warehouse1", action: "CREATE_ADJUSTMENT_REQUEST", document: null, from_status: null, to_status: "PENDING", detail: "", receipt_number: null, goods: [], ...over,
});
/** Who looks at it: an admin who did not send it, unless said otherwise. */
const show = ({ role = "ADMIN", id = 1 }: { role?: "ADMIN" | "WAREHOUSE"; id?: number } = {}) => {
  Object.assign(me, { role, id });
  return render(<AdjustmentRequestPage id={requestData.id} />);
};
const button = (name: string | RegExp) => screen.queryByRole("button", { name });
const more = async (user: ReturnType<typeof userEvent.setup>) => {
  if (!button("More")) return [];
  await user.click(button("More")!);
  return screen.getAllByRole("menuitem").map((m) => m.textContent);
};
/** The value of one of the details at the top. */
const fact = (name: string) => screen.queryByText(name, { selector: "dt" })?.parentElement?.querySelector("dd") ?? null;

beforeEach(() => {
  vi.clearAllMocks();
  requestData = { ...BASE_REQUEST, history: [...BASE_REQUEST.history] };
  for (const f of [approveMutate, rejectMutate, cancelMutate]) f.mockReset().mockImplementation(async () => requestData);
  history = [event({})];
  resetTrail();
  window.sessionStorage.clear();
});

describe("AdjustmentRequestPage", () => {
  it("shows the request's attached files, and names them in its history", () => {
    history = [event({ id: 2, action: "ATTACH_FILE", to_status: null, detail: "damage.jpg" }), ...history];
    show({ role: "WAREHOUSE", id: 2 });
    expect(screen.getByTestId("files")).toHaveTextContent("STOCK_ADJUSTMENT 42 PENDING");
    expect(within(screen.getByRole("region", { name: "History" })).getByText(/damage\.jpg/)).toBeInTheDocument();
  });

  it("Phase 14D: shows the exact lot, its expiry and the current balance for a batch request", () => {
    requestData = {
      ...BASE_REQUEST,
      reason_code: "EXPIRY_WRITE_OFF",
      batch: { id: 101, lot_no: "LOT-OLD", expiry_date: "2026-06-14", is_expired: true },
      current_balance: { on_hand: "5.000", reserved: "1.000", available: "4.000" },
    } as typeof BASE_REQUEST;
    show();
    expect(fact("Lot")).toHaveTextContent(/LOT-OLD.*exp 2026-06-14.*Expired/);
    expect(fact("Reason")).toHaveTextContent(/Expiry write-off/);
    expect(screen.getByRole("region", { name: "Current balance" })).toHaveTextContent(/On hand\s*5\s*Reserved\s*1\s*Available\s*4$/);
  });

  it("Phase 14D: a non-batch request shows no lot", () => {
    show();
    expect(fact("Reason")).toHaveTextContent("Cycle count variance");
    expect(fact("Lot")).toBeNull();
  });

  it("shows what it is about, who sent it and who decided it", () => {
    requestData = { ...requestData, status: "APPROVED", notes: "counted twice", reviewed_by: { id: 1, username: "admin1" } };
    history = [event({ id: 2, username: "admin1", at: "2026-01-01T11:00:00Z", action: "APPROVE_ADJUSTMENT_REQUEST", from_status: "PENDING", to_status: "APPROVED" }), event({})];
    show();
    expect(screen.getByRole("heading", { level: 1, name: "ADJ-000042" })).toBeInTheDocument();
    expect(screen.getByText("Coffee 1kg")).toHaveTextContent("Coffee 1kg WH-COFFEE");
    expect(fact("Warehouse / location")).toHaveTextContent("Main Warehouse · Default Location");
    expect(fact("Requested by")).toHaveTextContent("warehouse1");
    expect(fact("Reviewed by")).toHaveTextContent("admin1");
    expect(screen.getByRole("region", { name: "Note" })).toHaveTextContent("counted twice");
    const past = screen.getByRole("region", { name: "History" });
    const [approved, sent] = within(past).getAllByRole("listitem");
    expect(approved).toHaveTextContent(/^Approved.*admin1 · .*18:00/); // the clock in Bangkok
    expect(sent).toHaveTextContent(/^Pending.*warehouse1 · .*17:00/);
  });

  it("admin sees Approve/Reject on a PENDING request; confirming Approve calls the mutation", async () => {
    const user = userEvent.setup();
    show();
    await user.click(button("Approve")!);
    const dialog = screen.getByRole("dialog", { name: "Approve ADJ-000042?" });
    expect(dialog).toHaveTextContent("Coffee 1kg from 10 to 8 (−2)."); // what is about to change
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    expect(approveMutate).toHaveBeenCalledTimes(1);
    expect(approveMutate.mock.calls[0][0].id).toBe(42);
    expect(typeof approveMutate.mock.calls[0][0].idempotencyKey).toBe("string");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("ADJ-000042 approved"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("reject requires a non-blank reason before it can be confirmed", async () => {
    const user = userEvent.setup();
    show();
    await user.click(button("Reject")!);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Reject" })).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/rejection reason/i), "Counted again, original was correct");
    expect(within(dialog).getByRole("button", { name: "Reject" })).toBeEnabled();
    await user.click(within(dialog).getByRole("button", { name: "Reject" }));
    expect(rejectMutate).toHaveBeenCalledExactlyOnceWith({ id: 42, rejection_reason: "Counted again, original was correct" });
  });

  it("can't be decided a second time while the first answer is still on its way", async () => {
    const user = userEvent.setup();
    approveMutate.mockReturnValue(new Promise(() => {}));
    show();
    await user.click(button("Approve")!);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve" }));
    const busy = within(screen.getByRole("dialog")).getByRole("button", { name: "Working…" });
    expect(busy).toBeDisabled();
    await user.click(busy);
    expect(approveMutate).toHaveBeenCalledTimes(1);
  });

  it("warehouse role never sees Approve/Reject, only Cancel", async () => {
    const user = userEvent.setup();
    show({ role: "WAREHOUSE", id: 2 });
    expect(button("Approve")).toBeNull();
    expect(button("Reject")).toBeNull();
    expect(screen.getByText(/Waiting for an admin to approve it/)).toBeInTheDocument();
    expect(await more(user)).toEqual(["Cancel request"]);
    await user.click(screen.getByRole("menuitem"));
    const dialog = await screen.findByRole("dialog", { name: "Cancel ADJ-000042?" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel request" }));
    expect(cancelMutate).toHaveBeenCalledExactlyOnceWith({ id: 42 });
  });

  it("an already-decided request shows no decision actions at all", async () => {
    const user = userEvent.setup();
    requestData = { ...requestData, status: "APPROVED", reviewed_by: { id: 1, username: "admin1" } };
    show();
    expect(button("Approve")).toBeNull();
    expect(button("Reject")).toBeNull();
    expect(await more(user)).toEqual(["Stock movements"]);
  });

  it("a rejected one says why, and who rejected it", () => {
    requestData = { ...requestData, status: "REJECTED", rejection_reason: "miscounted", reviewed_by: { id: 1, username: "admin1" } };
    history = [event({ id: 2, username: "admin1", action: "REJECT_ADJUSTMENT_REQUEST", from_status: "PENDING", to_status: "REJECTED" }), event({})];
    show();
    expect(screen.getByText("Turned down: miscounted")).toBeInTheDocument();
    const status = screen.getByRole("region", { name: "Status of the document" });
    expect(within(status).getByText(/^admin1 · /)).toBeInTheDocument();
    expect(within(status).getByText(/The stock did not change/)).toBeInTheDocument();
  });

  it("surfaces a stale-quantity conflict with the actual current value, and lets the admin retry", async () => {
    const user = userEvent.setup();
    approveMutate.mockRejectedValue(
      new ApiError({ status: 409, message: "Someone already changed this balance to 12.000. Review and retry.", requestId: "req-stale-1" }),
    );
    show();
    await user.click(button("Approve")!);
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    expect(await within(dialog).findByText("The stock is 12 now, not 10 as when this was sent.")).toBeInTheDocument();
    expect(within(dialog).getByText(/req-stale-1/)).toBeInTheDocument();
    expect(refetch).toHaveBeenCalledTimes(1); // the page behind it is shown as it is now
    // the Approve action itself is still available to retry, not wedged shut
    expect(within(dialog).getByRole("button", { name: "Approve" })).toBeEnabled();
  });

  it("the stock changed after it was sent: it says so at once, and only offers what still works", async () => {
    const user = userEvent.setup();
    requestData = { ...BASE_REQUEST, current_balance: { on_hand: "12.000", reserved: "0.000", available: "12.000" } } as typeof BASE_REQUEST;
    const { unmount } = show();
    expect(screen.getByText("The stock is 12 now, not 10 as when this was sent.")).toBeInTheDocument();
    expect(screen.getByText(/can't be approved any more. Reject it/)).toBeInTheDocument();
    expect(button("Approve")).toBeNull();
    expect(button("Reject")).toBeInTheDocument();
    unmount();
    const own = show({ role: "WAREHOUSE", id: 2 });
    expect(screen.getByText(/can't be approved any more. Cancel it/)).toBeInTheDocument();
    expect(await more(user)).toEqual(["Cancel request"]);
    own.unmount();
    requestData = { ...requestData, status: "APPROVED" }; // the stock goes on changing after it is decided
    show();
    expect(screen.queryByText(/The stock is 12 now/)).toBeNull();
  });

  it("a different-key retry on an already-decided request shows the terminal message, not a success", async () => {
    const user = userEvent.setup();
    approveMutate.mockRejectedValue(new ApiError({ status: 409, message: "This request was already decided: APPROVED.", requestId: "req-term-1" }));
    show();
    await user.click(button("Approve")!);
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    expect(await within(dialog).findByText("This request was already decided: Approved")).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("retries approve after a lost response using the SAME Idempotency-Key, even across a reload", async () => {
    const user = userEvent.setup();
    approveMutate.mockRejectedValue(new ApiError({ kind: "network", message: "Failed to fetch" }));
    const { unmount } = show();
    await user.click(button("Approve")!);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve" }));
    expect(approveMutate).toHaveBeenCalledTimes(1);
    const firstKey = approveMutate.mock.calls[0][0].idempotencyKey as string;

    // the response was lost, so the key is NOT cleared; then the page reloads
    unmount();
    show();
    await user.click(button("Approve")!);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve" }));
    expect(approveMutate).toHaveBeenCalledTimes(2);
    expect(approveMutate.mock.calls[1][0].idempotencyKey).toBe(firstKey);
  });

  it("a successful approve clears the persisted key from storage", async () => {
    const user = userEvent.setup();
    show();
    await user.click(button("Approve")!);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(window.sessionStorage.getItem("adjreq-approve-key:42")).toBeNull());
  });
});

/* ------------------- R3.0 characterization (pre-refactor) ------------------- */

describe("AdjustmentRequestPage: the approval key (R3.0)", () => {
  const again = (user: ReturnType<typeof userEvent.setup>) => user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Approve" }));
  async function approveOnce(user: ReturnType<typeof userEvent.setup>) {
    await user.click(button("Approve")!);
    await again(user);
  }

  it("the key is created on render, persisted per request id, and sent as { id, idempotencyKey }", async () => {
    const user = userEvent.setup();
    show();
    const stored = window.sessionStorage.getItem("adjreq-approve-key:42");
    expect(stored).toMatch(/^adjreq-approve-/);
    await approveOnce(user);
    expect(approveMutate.mock.calls[0][0]).toEqual({ id: 42, idempotencyKey: stored });
  });

  it("keys are scoped per request id", () => {
    show();
    requestData = { ...requestData, id: 43 };
    show();
    const k42 = window.sessionStorage.getItem("adjreq-approve-key:42");
    const k43 = window.sessionStorage.getItem("adjreq-approve-key:43");
    expect(k42).toBeTruthy();
    expect(k43).toBeTruthy();
    expect(k42).not.toBe(k43);
  });

  it("a 409 'already decided' (case-insensitive) clears the key; the next attempt uses a fresh, unpersisted key", async () => {
    const user = userEvent.setup();
    approveMutate.mockRejectedValueOnce(new ApiError({ status: 409, message: "This request was ALREADY DECIDED: REJECTED." }));
    show();
    await approveOnce(user);
    await waitFor(() => expect(window.sessionStorage.getItem("adjreq-approve-key:42")).toBeNull());
    await again(user);
    expect(approveMutate.mock.calls[1][0].idempotencyKey).not.toBe(approveMutate.mock.calls[0][0].idempotencyKey);
    expect(window.sessionStorage.getItem("adjreq-approve-key:42")).toBeNull();
  });

  it("'already decided' with a non-409 status, and any other error, keep the key", async () => {
    const user = userEvent.setup();
    approveMutate.mockRejectedValueOnce(new ApiError({ status: 500, message: "already decided" }));
    approveMutate.mockRejectedValueOnce(new ApiError({ status: 409, message: "Stale quantity: on hand is now 9.000" }));
    show();
    const stored = window.sessionStorage.getItem("adjreq-approve-key:42");
    approveMutate.mockRejectedValueOnce(new ApiError({ status: 409, message: "Stale quantity: on hand is now 9.000" }));
    await approveOnce(user);
    await again(user);
    await again(user);
    expect(approveMutate.mock.calls.map((c) => c[0].idempotencyKey)).toEqual([stored, stored, stored]);
    expect(window.sessionStorage.getItem("adjreq-approve-key:42")).toBe(stored);
  });

  it("a self-approval rejection from the server is shown with its mapped copy and keeps the key", async () => {
    const user = userEvent.setup();
    approveMutate.mockRejectedValueOnce(new ApiError({ status: 403, message: "You cannot approve a request you submitted yourself" }));
    show();
    const stored = window.sessionStorage.getItem("adjreq-approve-key:42");
    await approveOnce(user);
    expect(await within(screen.getByRole("dialog")).findByText(/another admin/i)).toBeInTheDocument();
    expect(window.sessionStorage.getItem("adjreq-approve-key:42")).toBe(stored);
  });

  it("reject sends { id, rejection_reason } with no key", async () => {
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole("button", { name: /^reject$/i }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByRole("textbox"), "miscounted");
    await user.click(within(dialog).getByRole("button", { name: /^reject$/i }));
    expect(rejectMutate.mock.calls[0][0]).toEqual({ id: 42, rejection_reason: "miscounted" });
  });
});

/* ------------------- R4 approval UX (D-R4-6), exact values, history time ------------------- */

describe("AdjustmentRequestPage: R4", () => {
  it("an admin viewing their own PENDING request gets a hint and no Approve; Reject and Cancel remain", async () => {
    show({ id: 2 });
    expect(screen.getByText(/another admin must approve it/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^approve$/i })).toBeNull();
    expect(screen.getByRole("button", { name: /^reject$/i })).toBeInTheDocument();
    expect(await more(userEvent.setup())).toContain("Cancel request");
  });

  it("another admin sees Approve and no self-approval hint", () => {
    show({ id: 1 });
    expect(screen.getByRole("button", { name: /^approve$/i })).toBeInTheDocument();
    expect(screen.queryByText(/another admin must approve it/i)).toBeNull();
  });

  it("the difference is an exact decimal with a real minus sign, never a float", () => {
    requestData = { ...requestData, observed_quantity: "0.300", requested_quantity: "0.100" };
    show();
    expect(screen.getByRole("article")).toHaveTextContent(/0\.3.*0\.1.*\(−0\.2\)/);
  });

  it("an APPROVED request leads to its ledger movement by reference; a PENDING one does not", async () => {
    const user = userEvent.setup();
    requestData = { ...requestData, status: "APPROVED" };
    const { unmount } = show();
    await more(user);
    await user.click(screen.getByRole("menuitem", { name: "Stock movements" }));
    expect(push).toHaveBeenCalledWith("/inventory/ledger?reference_number=ADJ-000042");
    unmount();
    requestData = { ...requestData, status: "PENDING" };
    show();
    expect(await more(user)).not.toContain("Stock movements");
  });

  it("is translated: Thai reason label, actions and history action", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    try {
      render(
        <LanguageProvider initialLocale="th">
          <AdjustmentRequestPage id={42} />
        </LanguageProvider>,
      );
      expect(screen.getByText("นับสต็อกไม่ตรง")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "อนุมัติ" })).toBeInTheDocument();
      expect(within(screen.getByRole("region", { name: "ประวัติ" })).getByText("รออนุมัติ")).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
