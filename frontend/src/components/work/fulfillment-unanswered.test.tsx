import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";
import { DEFAULT_SCANNER_TIMING } from "./use-scanner";

/*
 * A scan / undo without an answer may or may not have counted. The query layer
 * has already sent it again by itself; when that brings no answer either, the
 * console says so, sends NOTHING else for this order, and offers to send the
 * SAME request (same key) once more. Only its answer settles it: the recorded
 * result when it counted, a refusal when it did not.
 */

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@tanstack/react-query", () => ({ useQueries: () => [] }));

// Entry points that bypass the visible scan field: a camera decode and an
// allocation choice. Rendered as always-present triggers so a test can fire
// them while the console is locked and prove the HANDLER refuses.
vi.mock("./camera-barcode-scanner", () => ({
  CameraBarcodeScanner: ({ onDecode }: { onDecode: (v: string) => void }) => (
    <button type="button" onClick={() => onDecode("885000000009")}>
      fake camera decode
    </button>
  ),
}));
vi.mock("./allocation-picker", () => ({
  AllocationPicker: ({ open, onChoose }: { open: boolean; onChoose: (id: number) => void }) =>
    open ? (
      <button type="button" onClick={() => onChoose(8)}>
        fake choose allocation
      </button>
    ) : null,
}));

const scanMutate = vi.fn();
const undoMutate = vi.fn();
const completeMutate = vi.fn();
const packScanMutate = vi.fn();
const completePackMutate = vi.fn();
const refetch = vi.fn();
let detail: unknown;
let scanState = { isPending: false, failureCount: 0 };
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { id: 1, username: "me", role: "WAREHOUSE" } }) }));

const SUGAR = (picked = "0.000", packed = "0.000") => ({
  id: 9,
  sales_order_id: 7,
  product_id: 3,
  quantity: "2.000",
  unit_price: "640.00",
  total_price: "1280.00",
  batch_allocations: [],
  fulfillment_allocations: [
    { id: 8, batch_id: null, stock_balance_id: 4, quantity: "2.000", picked_quantity: picked, packed_quantity: packed },
  ],
});

function makeDetail(picked = "0.000", status = "PICKING", packed = "0.000") {
  return {
    id: 7,
    so_number: "SO-000007",
    customer_id: 1,
    status,
    total_amount: "1280",
    created_at: "2026-09-08T13:02:11",
    items: [SUGAR(picked, packed)],
    picked_at: null,
    picked_by_user_id: null,
    packed_at: null,
    packed_by_user_id: null,
    shipped_at: null,
    shipped_by_user_id: null,
    shipment_number: null,
  };
}

vi.mock("@/lib/query/sales", () => ({
  useSalesOrder: () => ({ data: detail, isLoading: false, isError: false, refetch }),
  useSalesOrders: () => ({ data: { items: [{ id: 7, attention_reason: null }] } }),
  useProductLookup: () => ({
    data: { 3: { id: 3, sku: "WH-SUGAR-25KG", product_name: "Refined Sugar Sack 25kg", barcode: "885000000009", track_batch: false } },
  }),
  resolveBarcode: vi.fn(async () => null),
  useStartPicking: () => ({ mutate: vi.fn(), isPending: false }),
  useScanPick: () => ({ mutate: scanMutate, ...scanState }),
  useScanPack: () => ({ mutate: packScanMutate, isPending: false }),
  useCompletePicking: () => ({ mutate: completeMutate, isPending: false }),
  useCompletePacking: () => ({ mutate: completePackMutate, isPending: false }),
  useUndoPick: () => ({ mutate: undoMutate, isPending: false }),
  useUndoPack: () => ({ mutate: vi.fn(), isPending: false }),
  useReleaseFulfillment: () => ({ mutate: vi.fn(), isPending: false }),
  useTakeOverFulfillment: () => ({ mutate: vi.fn(), isPending: false }),
  usePackingSlipData: () => ({ isLoading: true }),
  useShippingLabelData: () => ({ isLoading: true }),
}));

import { FulfillmentConsole } from "./fulfillment-console";

let clock = 0;
let nowSpy: MockInstance<() => number>;

beforeEach(() => {
  [push, scanMutate, undoMutate, completeMutate, packScanMutate, completePackMutate, refetch, toast.success, toast.error].forEach((m) =>
    m.mockReset(),
  );
  detail = makeDetail();
  scanState = { isPending: false, failureCount: 0 };
  refetch.mockResolvedValue({ isSuccess: false });
  clock = 1_700_000_000_000;
  nowSpy = vi.spyOn(Date, "now").mockImplementation(() => clock);
});
afterEach(() => nowSpy.mockRestore());

const scanInput = () => screen.getByLabelText("Barcode scan input");
async function scan(user: ReturnType<typeof userEvent.setup>, code = "885000000009") {
  clock += DEFAULT_SCANNER_TIMING.dedupeMs + 1_000;
  await user.click(scanInput());
  await user.type(scanInput(), `${code}{Enter}`);
}

const ok = (picked: string) => ({
  sales_order_id: 7,
  so_number: "SO-000007",
  status: "PICKING",
  allocation_id: 8,
  quantity: "2.000",
  picked_quantity: picked,
  packed_quantity: "0.000",
});

describe("the flash of a scanned line", () => {
  it("is called off when the page is left before it is over", () => {
    const start = vi.spyOn(window, "setTimeout");
    const stop = vi.spyOn(window, "clearTimeout");
    scanMutate.mockImplementation((_a, opts) => opts.onSuccess(ok("1.000")));
    const page = render(<FulfillmentConsole orderId={7} mode="pick" />);
    clock += DEFAULT_SCANNER_TIMING.dedupeMs + 1_000;
    fireEvent.click(screen.getByRole("button", { name: "fake camera decode" }));
    const flash = start.mock.calls.findIndex(([, ms]) => ms === 650);
    expect(flash).toBeGreaterThan(-1);

    page.unmount();
    expect(stop).toHaveBeenCalledWith(start.mock.results[flash].value);
    start.mockRestore();
    stop.mockRestore();
  });
});

/** no response reached the browser: it may have counted */
const lost = () => ApiError.network(new TypeError("fetch failed"));
const refused = (message: string) => new ApiError({ status: 409, message, requestId: "req-77" });

const undoButton = () => screen.getByRole("button", { name: /undo one/i });
const completeButton = (name = "Complete picking") => screen.getByRole("button", { name });
const tryAgain = () => screen.getByRole("button", { name: "Try again" });
const UNKNOWN = "The result of the last request is unknown";

/** every fulfilment mutation entry point refuses */
async function expectAllMutationsBlocked(user: ReturnType<typeof userEvent.setup>, completeName = "Complete picking") {
  const before = { scan: scanMutate.mock.calls.length, undo: undoMutate.mock.calls.length, complete: completeMutate.mock.calls.length };
  // barcode field + its Enter button
  expect(scanInput()).toBeDisabled();
  expect(screen.getByRole("button", { name: "Enter" })).toBeDisabled();
  await user.type(scanInput(), "885000000009{Enter}");
  // camera decode (bypasses the field) — the handler must refuse
  clock += DEFAULT_SCANNER_TIMING.dedupeMs + 1_000;
  await user.click(screen.getByRole("button", { name: "fake camera decode" }));
  // undo + complete
  expect(undoButton()).toBeDisabled();
  await user.click(undoButton());
  expect(completeButton(completeName)).toBeDisabled();
  await user.click(completeButton(completeName));
  expect(scanMutate.mock.calls.length).toBe(before.scan);
  expect(undoMutate.mock.calls.length).toBe(before.undo);
  expect(completeMutate.mock.calls.length).toBe(before.complete);
}

describe("a scan without an answer", () => {
  it("says the outcome is unknown and blocks scan, camera, undo and complete", async () => {
    const user = userEvent.setup();
    detail = makeDetail("1.000"); // something to undo
    scanMutate.mockImplementationOnce((_a, opts) => {
      opts.onError(lost());
      opts.onSettled?.();
    });
    render(<FulfillmentConsole orderId={7} mode="pick" />);
    await scan(user);

    expect(await screen.findByText(UNKNOWN)).toBeInTheDocument();
    expect(screen.getByText(/result of this scan is unknown/i)).toBeInTheDocument();
    expect(screen.queryByText(/nothing was counted/i)).not.toBeInTheDocument();
    await expectAllMutationsBlocked(user);
    expect(refetch).not.toHaveBeenCalled(); // no GET can prove what happened to it
  });

  it.each([
    ["a server error", new ApiError({ status: 500, message: "Internal server error", requestId: "req-500" })],
    ["a rate limit", new ApiError({ status: 429, message: "Too many requests" })],
    ["an unreadable answer", ApiError.parse(new Error("bad json"))],
  ])("%s is not an answer either", async (_name, error) => {
    const user = userEvent.setup();
    scanMutate.mockImplementationOnce((_a, opts) => opts.onError(error));
    render(<FulfillmentConsole orderId={7} mode="pick" />);
    await scan(user);
    expect(await screen.findByText(UNKNOWN)).toBeInTheDocument();
    expect(scanInput()).toBeDisabled();
  });

  it("Try again sends the same scan with the same key, and its result unlocks the console", async () => {
    const user = userEvent.setup();
    scanMutate
      .mockImplementationOnce((_a, opts) => opts.onError(lost()))
      .mockImplementationOnce((_a, opts) => opts.onError(lost()))
      .mockImplementation((_a, opts) => opts.onSuccess(ok("1.000")));
    render(<FulfillmentConsole orderId={7} mode="pick" />);
    await scan(user);
    await user.click(await screen.findByRole("button", { name: "Try again" })); // still no answer
    expect(scanInput()).toBeDisabled();
    await user.click(tryAgain());

    expect(await screen.findByText("✓ Picked +1.000 / 2.000")).toBeInTheDocument();
    expect(screen.queryByText(UNKNOWN)).not.toBeInTheDocument();
    expect(scanInput()).toBeEnabled();
    const [first, second, third] = scanMutate.mock.calls.map((c) => c[0]);
    expect(first.operationKey).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
    expect(second).toEqual(first);
    expect(third).toEqual(first);

    // the next physical scan is a new request
    await scan(user);
    expect(scanMutate.mock.calls[3][0].operationKey).not.toBe(first.operationKey);
  });

  it("a refusal on Try again means it never counted: says why, shows the server's counts, unlocks", async () => {
    const user = userEvent.setup();
    scanMutate
      .mockImplementationOnce((_a, opts) => opts.onError(lost()))
      .mockImplementationOnce((_a, opts) => opts.onError(refused("ALLOCATION_SCAN_EXCEEDS_REMAINING")));
    refetch.mockImplementation(async () => ({ isSuccess: true, data: (detail = makeDetail("2.000")) }));
    render(<FulfillmentConsole orderId={7} mode="pick" />);
    await scan(user);
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/exceed the quantity required.*Request req-77/i)).toBeInTheDocument();
    expect(screen.queryByText(UNKNOWN)).not.toBeInTheDocument();
    expect(refetch).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(completeButton()).toBeEnabled()); // 2.000 / 2.000 on the server
  });

  it("while it is being sent again by itself, says so and asks not to scan again", () => {
    scanState = { isPending: true, failureCount: 1 };
    render(<FulfillmentConsole orderId={7} mode="pick" />);
    expect(screen.getByText("No answer yet, sending again")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });
});

describe("an undo without an answer", () => {
  it("is announced, blocks the console, and Try again repeats it with the same key", async () => {
    const user = userEvent.setup();
    detail = makeDetail("1.000");
    undoMutate
      .mockImplementationOnce((_a, opts) => opts.onError(lost()))
      .mockImplementationOnce((_a, opts) => opts.onSuccess(ok("0.000")));
    render(<FulfillmentConsole orderId={7} mode="pick" />);
    await user.click(undoButton());
    expect(toast.error).toHaveBeenCalledWith("Undo picked failed", {
      description: expect.stringMatching(/result of this undo is unknown/i),
    });
    await expectAllMutationsBlocked(user);
    await user.click(tryAgain());
    expect(await screen.findByText(/↶ Picked undone · now 0\.000 \/ 2\.000/)).toBeInTheDocument();
    expect(undoMutate.mock.calls[1][0]).toEqual(undoMutate.mock.calls[0][0]);
    expect(scanInput()).toBeEnabled();
  });

  it("together with a scan: both are sent again, and both must be answered", async () => {
    const user = userEvent.setup();
    detail = makeDetail("1.000");
    let undo!: { onSuccess: (d: unknown) => void; onError: (e: unknown) => void };
    undoMutate.mockImplementationOnce((_a, o) => (undo = o)); // in flight
    scanMutate.mockImplementationOnce((_a, opts) => opts.onError(lost()));
    render(<FulfillmentConsole orderId={7} mode="pick" />);
    await user.click(undoButton());
    await scan(user);
    await act(async () => undo.onError(lost()));

    scanMutate.mockImplementationOnce((_a, opts) => opts.onSuccess(ok("2.000")));
    undoMutate.mockImplementationOnce((_a, opts) => opts.onError(lost()));
    await user.click(tryAgain());
    expect(screen.getByText(UNKNOWN)).toBeInTheDocument(); // the undo is still open
    expect(scanInput()).toBeDisabled();

    undoMutate.mockImplementationOnce((_a, opts) => opts.onSuccess(ok("1.000")));
    await user.click(tryAgain());
    expect(screen.queryByText(UNKNOWN)).not.toBeInTheDocument();
    expect(scanMutate).toHaveBeenCalledTimes(2); // the answered scan is not sent a third time
    expect(undoMutate).toHaveBeenCalledTimes(3);
  });
});

describe("every way to send something", () => {
  it("an allocation choice that would send a scan is refused while locked", async () => {
    const user = userEvent.setup();
    scanMutate
      .mockImplementationOnce((_a, opts) => opts.onError(new ApiError({ status: 409, message: "ALLOCATION_IDENTIFICATION_REQUIRED" })))
      .mockImplementationOnce((_a, opts) => opts.onError(lost()));
    render(<FulfillmentConsole orderId={7} mode="pick" />);
    await scan(user); // → picker opens (definitive, nothing counted)
    const choose = await screen.findByRole("button", { name: "fake choose allocation" });
    clock += DEFAULT_SCANNER_TIMING.dedupeMs + 1_000;
    await user.click(screen.getByRole("button", { name: "fake camera decode" })); // lost → lock
    expect(await screen.findByText(UNKNOWN)).toBeInTheDocument();
    fireEvent.click(choose);
    expect(scanMutate).toHaveBeenCalledTimes(2); // the choice sent nothing
  });

  it("pack mode: scan and Complete packing are locked too", async () => {
    const user = userEvent.setup();
    detail = makeDetail("2.000", "PACKING", "2.000"); // fully packed: Complete packing would be enabled
    packScanMutate.mockImplementationOnce((_a, opts) => opts.onError(lost()));
    render(<FulfillmentConsole orderId={7} mode="pack" />);
    expect(completeButton("Complete packing")).toBeEnabled();
    clock += DEFAULT_SCANNER_TIMING.dedupeMs + 1_000;
    await user.click(screen.getByRole("button", { name: "fake camera decode" }));
    expect(await screen.findByText(UNKNOWN)).toBeInTheDocument();
    expect(completeButton("Complete packing")).toBeDisabled();
    await user.click(completeButton("Complete packing"));
    clock += DEFAULT_SCANNER_TIMING.dedupeMs + 1_000;
    await user.click(screen.getByRole("button", { name: "fake camera decode" }));
    expect(completePackMutate).not.toHaveBeenCalled();
    expect(packScanMutate).toHaveBeenCalledTimes(1);
  });
});

describe("normal operation", () => {
  it("successful scans and undo: no refresh GET, one request each, no lock", async () => {
    const user = userEvent.setup();
    scanMutate.mockImplementation((_a, opts) => opts.onSuccess(ok("1.000")));
    undoMutate.mockImplementation((_a, opts) => opts.onSuccess(ok("0.000")));
    render(<FulfillmentConsole orderId={7} mode="pick" />);
    await scan(user);
    expect(await screen.findByText("✓ Picked +1.000 / 2.000")).toBeInTheDocument();
    await user.click(undoButton());
    expect(await screen.findByText(/↶ Picked undone · now 0\.000 \/ 2\.000/)).toBeInTheDocument();
    expect(scanMutate).toHaveBeenCalledTimes(1);
    expect(undoMutate).toHaveBeenCalledTimes(1);
    expect(refetch).not.toHaveBeenCalled();
    expect(scanInput()).toBeEnabled();
  });

  it("a verified rejection keeps its definitive copy, does not refresh and does not lock", async () => {
    const user = userEvent.setup();
    scanMutate.mockImplementation((_a, opts) =>
      opts.onError(new ApiError({ status: 409, message: "PRODUCT_NOT_IN_ORDER", requestId: "req-77" })),
    );
    render(<FulfillmentConsole orderId={7} mode="pick" />);
    await scan(user);
    expect(await screen.findByText(/isn.t on this order.*Request req-77/i)).toBeInTheDocument();
    expect(refetch).not.toHaveBeenCalled();
    expect(scanInput()).toBeEnabled();
  });

  it("the scanner dedupe window still collapses a repeat of the same code into one request", async () => {
    const user = userEvent.setup();
    scanMutate.mockImplementation((_a, opts) => opts.onSuccess(ok("1.000")));
    render(<FulfillmentConsole orderId={7} mode="pick" />);
    await scan(user);
    await user.type(scanInput(), "885000000009{Enter}"); // same code, clock not advanced
    expect(scanMutate).toHaveBeenCalledTimes(1);
  });
});
