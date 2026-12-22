import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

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

const approveMutate = vi.fn();
const rejectMutate = vi.fn();
const cancelMutate = vi.fn();
let requestData = { ...BASE_REQUEST };
let approveState = { mutate: approveMutate, isPending: false, isError: false, error: undefined as unknown };
let rejectState = { mutate: rejectMutate, isPending: false, isError: false, error: undefined as unknown };
let cancelState = { mutate: cancelMutate, isPending: false, isError: false, error: undefined as unknown };

vi.mock("@/lib/query/stock-adjustment-requests", () => ({
  useStockAdjustmentRequest: () => ({ data: requestData, isLoading: false, isError: false, error: undefined, refetch: vi.fn() }),
  useApproveStockAdjustmentRequest: () => approveState,
  useRejectStockAdjustmentRequest: () => rejectState,
  useCancelStockAdjustmentRequest: () => cancelState,
}));

vi.mock("@/components/documents/attachments", () => ({
  AttachmentsSection: ({ type, id, status }: { type: string; id: number; status: string }) => <div data-testid="files">{`${type} ${id} ${status}`}</div>,
}));

import { StockAdjustmentRequestDetailBody } from "./request-detail";
import { LanguageProvider } from "@/lib/i18n/client";

beforeEach(() => {
  approveMutate.mockReset();
  rejectMutate.mockReset();
  cancelMutate.mockReset();
  requestData = { ...BASE_REQUEST, history: [...BASE_REQUEST.history] };
  approveState = { mutate: approveMutate, isPending: false, isError: false, error: undefined };
  rejectState = { mutate: rejectMutate, isPending: false, isError: false, error: undefined };
  cancelState = { mutate: cancelMutate, isPending: false, isError: false, error: undefined };
  window.sessionStorage.clear();
});

describe("StockAdjustmentRequestDetailBody", () => {
  it("shows the request's attached files, and names them in its history", () => {
    requestData.history.push({ action: "ATTACH_FILE", actor: "warehouse1", at: "2026-01-01T10:05:00Z", detail: "damage.jpg" });
    render(<StockAdjustmentRequestDetailBody id={42} role="WAREHOUSE" />);
    expect(screen.getByTestId("files")).toHaveTextContent("STOCK_ADJUSTMENT 42 PENDING");
    expect(screen.getByText("Attach file")).toBeInTheDocument();
  });

  it("Phase 14D: shows the exact lot, its expiry and the current balance for a batch request", () => {
    requestData = {
      ...BASE_REQUEST,
      reason_code: "EXPIRY_WRITE_OFF",
      batch: { id: 101, lot_no: "LOT-OLD", expiry_date: "2026-06-14", is_expired: true },
      current_balance: { on_hand: "5.000", reserved: "1.000", available: "4.000" },
    } as typeof BASE_REQUEST;
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" onDone={vi.fn()} />);
    expect(screen.getByText("LOT-OLD")).toBeInTheDocument();
    expect(screen.getByText(/exp 2026-06-14/)).toBeInTheDocument();
    expect(screen.getByText("Expired")).toBeInTheDocument();
    expect(screen.getByText(/Expiry write-off/)).toBeInTheDocument();
    const balance = screen.getByText("Current balance").parentElement!;
    expect(balance).toHaveTextContent(/On hand\s*5\.00.*Reserved\s*1\.00.*Available\s*4\.00/);
  });

  it("Phase 14D: a non-batch request shows no lot row", () => {
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" onDone={vi.fn()} />);
    expect(screen.queryByText("Lot")).not.toBeInTheDocument();
  });

  it("shows the request detail and its inline lifecycle history", () => {
    requestData.history = [
      { action: "CREATE_ADJUSTMENT_REQUEST", actor: "warehouse1", at: "2026-01-01T10:00:00Z", detail: "PENDING" },
      { action: "APPROVE_ADJUSTMENT_REQUEST", actor: "admin1", at: "2026-01-01T11:00:00Z", detail: "PENDING -> APPROVED" },
    ];
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    expect(screen.getByText("ADJ-000042")).toBeInTheDocument();
    expect(screen.getAllByText(/warehouse1/).length).toBeGreaterThan(0);
    expect(screen.getByText(/CREATE ADJUSTMENT REQUEST/i)).toBeInTheDocument();
    expect(screen.getByText(/APPROVE ADJUSTMENT REQUEST/i)).toBeInTheDocument();
    expect(screen.getByText(/admin1/)).toBeInTheDocument();
  });

  it("admin sees Approve/Reject on a PENDING request; confirming Approve calls the mutation", async () => {
    const user = userEvent.setup();
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    await user.click(screen.getByRole("button", { name: /^approve$/i }));
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /^approve$/i }));
    expect(approveMutate).toHaveBeenCalledTimes(1);
    expect(approveMutate.mock.calls[0][0].id).toBe(42);
    expect(typeof approveMutate.mock.calls[0][0].idempotencyKey).toBe("string");
  });

  it("reject requires a non-blank reason before it can be confirmed", async () => {
    const user = userEvent.setup();
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    await user.click(screen.getByRole("button", { name: /^reject$/i }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("button", { name: /^reject$/i })).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/rejection reason/i), "Counted again, original was correct");
    expect(within(dialog).getByRole("button", { name: /^reject$/i })).toBeEnabled();
    await user.click(within(dialog).getByRole("button", { name: /^reject$/i }));
    expect(rejectMutate).toHaveBeenCalledTimes(1);
    expect(rejectMutate.mock.calls[0][0]).toEqual({ id: 42, rejection_reason: "Counted again, original was correct" });
  });

  it("disables Approve/Reject while a decision is already pending, to prevent a second submission", () => {
    approveState = { mutate: approveMutate, isPending: true, isError: false, error: undefined };
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    expect(screen.getByRole("button", { name: /^approve$/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^reject$/i })).toBeDisabled();
  });

  it("warehouse role never sees Approve/Reject, only Cancel", () => {
    render(<StockAdjustmentRequestDetailBody id={42} role="warehouse" />);
    expect(screen.queryByRole("button", { name: /^approve$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^reject$/i })).toBeNull();
    expect(screen.getByRole("button", { name: /cancel request/i })).toBeInTheDocument();
  });

  it("an already-decided (APPROVED) request shows no decision actions at all", () => {
    requestData.status = "APPROVED";
    requestData.reviewed_by = { id: 1, username: "admin1" };
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    expect(screen.queryByRole("button", { name: /^approve$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^reject$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /cancel request/i })).toBeNull();
  });

  it("surfaces a stale-quantity conflict with the actual current value, and lets the admin retry", async () => {
    const user = userEvent.setup();
    approveState = {
      mutate: approveMutate,
      isPending: false,
      isError: true,
      error: new ApiError({
        status: 409,
        message: "Someone already changed this balance to 12.000. Review and retry.",
        requestId: "req-stale-1",
      }),
    };
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    await user.click(screen.getByRole("button", { name: /^approve$/i }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/already changed this balance to 12\.000/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/req-stale-1/)).toBeInTheDocument();
    // the Approve action itself is still available to retry, not wedged shut
    expect(within(dialog).getByRole("button", { name: /^approve$/i })).toBeEnabled();
  });

  it("a different-key retry on an already-decided request shows the terminal message, not a mutation", async () => {
    const user = userEvent.setup();
    approveState = {
      mutate: approveMutate,
      isPending: false,
      isError: true,
      error: new ApiError({ status: 409, message: "This request was already decided: APPROVED.", requestId: "req-term-1" }),
    };
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    await user.click(screen.getByRole("button", { name: /^approve$/i }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/already decided: APPROVED/i)).toBeInTheDocument();
  });

  it("retries approve after a lost response using the SAME Idempotency-Key, even across a reload", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    await user.click(screen.getByRole("button", { name: /^approve$/i }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^approve$/i }));
    expect(approveMutate).toHaveBeenCalledTimes(1);
    const firstKey = approveMutate.mock.calls[0][0].idempotencyKey as string;

    // simulate a lost response: the key is NOT cleared (no success, no
    // "already decided" error) — then the page reloads (unmount + remount).
    unmount();
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    await user.click(screen.getByRole("button", { name: /^approve$/i }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^approve$/i }));
    expect(approveMutate).toHaveBeenCalledTimes(2);
    expect(approveMutate.mock.calls[1][0].idempotencyKey).toBe(firstKey);
  });

  it("a successful approve clears the persisted key from storage", async () => {
    const user = userEvent.setup();
    approveMutate.mockImplementation((_vars, opts) => {
      opts.onSuccess({ ...requestData, status: "APPROVED" });
    });
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    await user.click(screen.getByRole("button", { name: /^approve$/i }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^approve$/i }));
    expect(window.sessionStorage.getItem("adjreq-approve-key:42")).toBeNull();
  });
});

/* ------------------- R3.0 characterization (pre-refactor) ------------------- */

describe("StockAdjustmentRequestDetailBody — approval key characterization (R3.0)", () => {
  async function approveOnce(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: /^approve$/i }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^approve$/i }));
  }

  it("the key is created on render, persisted per request id, and sent as { id, idempotencyKey }", async () => {
    const user = userEvent.setup();
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    const stored = window.sessionStorage.getItem("adjreq-approve-key:42");
    expect(stored).toMatch(/^adjreq-approve-/);
    await approveOnce(user);
    expect(approveMutate.mock.calls[0][0]).toEqual({ id: 42, idempotencyKey: stored });
  });

  it("keys are scoped per request id", () => {
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    requestData = { ...requestData, id: 43 };
    render(<StockAdjustmentRequestDetailBody id={43} role="admin" />);
    const k42 = window.sessionStorage.getItem("adjreq-approve-key:42");
    const k43 = window.sessionStorage.getItem("adjreq-approve-key:43");
    expect(k42).toBeTruthy();
    expect(k43).toBeTruthy();
    expect(k42).not.toBe(k43);
  });

  it("a 409 'already decided' (case-insensitive) clears the key; the next attempt uses a fresh, unpersisted key", async () => {
    const user = userEvent.setup();
    approveMutate.mockImplementationOnce((_v, opts) => opts.onError(new ApiError({ status: 409, message: "This request was ALREADY DECIDED: REJECTED." })));
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    await approveOnce(user);
    expect(window.sessionStorage.getItem("adjreq-approve-key:42")).toBeNull();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^approve$/i }));
    expect(approveMutate.mock.calls[1][0].idempotencyKey).not.toBe(approveMutate.mock.calls[0][0].idempotencyKey);
    expect(window.sessionStorage.getItem("adjreq-approve-key:42")).toBeNull();
  });

  it("'already decided' with a non-409 status, and any other error, keep the key", async () => {
    const user = userEvent.setup();
    approveMutate.mockImplementationOnce((_v, opts) => opts.onError(new ApiError({ status: 500, message: "already decided" })));
    approveMutate.mockImplementationOnce((_v, opts) => opts.onError(new ApiError({ status: 409, message: "Stale quantity: on hand is now 9.000" })));
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    const stored = window.sessionStorage.getItem("adjreq-approve-key:42");
    await approveOnce(user);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^approve$/i }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^approve$/i }));
    expect(approveMutate.mock.calls.map((c) => c[0].idempotencyKey)).toEqual([stored, stored, stored]);
    expect(window.sessionStorage.getItem("adjreq-approve-key:42")).toBe(stored);
  });

  it("a self-approval rejection from the server is shown with its mapped copy and keeps the key", async () => {
    const user = userEvent.setup();
    approveMutate.mockImplementationOnce((_v, opts) =>
      opts.onError(new ApiError({ status: 403, message: "You cannot approve a request you submitted yourself" })),
    );
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    const stored = window.sessionStorage.getItem("adjreq-approve-key:42");
    await approveOnce(user);
    expect(window.sessionStorage.getItem("adjreq-approve-key:42")).toBe(stored);
  });

  it("reject sends { id, rejection_reason } with no key; cancel is offered to the warehouse role on PENDING", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    await user.click(screen.getByRole("button", { name: /^reject$/i }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByRole("textbox"), "miscounted");
    await user.click(within(dialog).getByRole("button", { name: /^reject$/i }));
    expect(rejectMutate.mock.calls[0][0]).toEqual({ id: 42, rejection_reason: "miscounted" });
    unmount();
    render(<StockAdjustmentRequestDetailBody id={42} role="warehouse" />);
    expect(screen.queryByRole("button", { name: /^approve$/i })).toBeNull();
    expect(screen.getByRole("button", { name: /cancel request/i })).toBeInTheDocument();
  });
});

/* ------------------- R4 approval UX (D-R4-6), exact values, history time ------------------- */

describe("StockAdjustmentRequestDetailBody — R4", () => {
  it("an admin viewing their own PENDING request gets a hint and no Approve; Reject and Cancel remain", () => {
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" currentUserId={2} />);
    expect(screen.getByText(/another admin must approve it/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^approve$/i })).toBeNull();
    expect(screen.getByRole("button", { name: /^reject$/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /cancel request/i })).toBeInTheDocument();
  });

  it("another admin sees Approve and no self-approval hint", () => {
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" currentUserId={1} />);
    expect(screen.getByRole("button", { name: /^approve$/i })).toBeInTheDocument();
    expect(screen.queryByText(/another admin must approve it/i)).toBeNull();
  });

  it("the difference is an exact decimal with a real minus sign, never a float", () => {
    requestData = { ...requestData, observed_quantity: "0.300", requested_quantity: "0.100" };
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    expect(screen.getByText("(−0.200)")).toBeInTheDocument();
  });

  it("history: a zoned instant shows on the Bangkok clock; a naive one is shown as stored and labelled", () => {
    requestData.history = [
      { action: "CREATE_ADJUSTMENT_REQUEST", actor: "warehouse1", at: "2026-01-01T10:00:00Z", detail: "PENDING" },
      { action: "APPROVE_ADJUSTMENT_REQUEST", actor: "admin1", at: "2026-01-01T11:00:00", detail: "PENDING -> APPROVED" },
    ];
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    expect(screen.getByText("2026-01-01 17:00")).toBeInTheDocument();
    expect(screen.getByText(/2026-01-01 11:00/)).toBeInTheDocument();
    expect(screen.getByText("(stored time)")).toBeInTheDocument();
  });

  it("an APPROVED request links to its ledger movement by reference; a PENDING one does not", () => {
    requestData = { ...requestData, status: "APPROVED" };
    const { unmount } = render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    expect(screen.getByRole("link", { name: /view in ledger/i })).toHaveAttribute(
      "href",
      "/inventory/ledger?reference_number=ADJ-000042",
    );
    unmount();
    requestData = { ...requestData, status: "PENDING" };
    render(<StockAdjustmentRequestDetailBody id={42} role="admin" />);
    expect(screen.queryByRole("link", { name: /view in ledger/i })).toBeNull();
  });

  it("is translated: Thai reason label, actions and history action", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    try {
      render(
        <LanguageProvider initialLocale="th">
          <StockAdjustmentRequestDetailBody id={42} role="admin" currentUserId={1} />
        </LanguageProvider>,
      );
      expect(screen.getByText("นับสต็อกไม่ตรง")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "อนุมัติ" })).toBeInTheDocument();
      expect(screen.getByText("สร้างคำขอปรับยอด")).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
