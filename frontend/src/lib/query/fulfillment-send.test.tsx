import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api/errors";

/* A scan or undo without an answer is sent again by itself: twice, with the same key, then given up. */
const bffJson = vi.fn();
vi.mock("@/lib/api/browser", () => ({ bffJson: (...a: unknown[]) => bffJson(...a) }));

import { RESEND_DELAYS_MS, useScanPick, useUndoPack } from "./sales";

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);
const lost = () => ApiError.network(new TypeError("fetch failed"));
const result = { data: { sales_order_id: 7, allocation_id: 8, quantity: "2", picked_quantity: "1", packed_quantity: "0" } };
const keys = () => bffJson.mock.calls.map((c) => c[2].headers["Idempotency-Key"]);
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  bffJson.mockReset();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("sending a scan or an undo", () => {
  it("sends the same request again with the same key until it is answered", async () => {
    bffJson.mockRejectedValueOnce(lost()).mockRejectedValueOnce(lost()).mockResolvedValue(result);
    const { result: hook } = renderHook(() => useScanPick(), { wrapper });
    const onSuccess = vi.fn();
    act(() => hook.current.mutate({ id: 7, operationKey: "k-1", barcode: "885" }, { onSuccess }));
    await wait(0);
    expect(bffJson).toHaveBeenCalledTimes(1);
    expect(hook.current.failureCount).toBe(1);
    await wait(RESEND_DELAYS_MS[0]);
    expect(bffJson).toHaveBeenCalledTimes(2);
    await wait(RESEND_DELAYS_MS[1]);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(keys()).toEqual(["k-1", "k-1", "k-1"]);
    for (const call of bffJson.mock.calls) {
      expect(call[0]).toBe("/api/bff/sales-orders/7/scan-pick");
      expect(call[2].json).toEqual({ barcode: "885" });
      expect(call[2].signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("gives up after the third send", async () => {
    bffJson.mockRejectedValue(lost());
    const { result: hook } = renderHook(() => useUndoPack(), { wrapper });
    const onError = vi.fn();
    act(() => hook.current.mutate({ id: 7, operationKey: "k-2", allocation_id: 8, quantity: "1" }, { onError }));
    await wait(RESEND_DELAYS_MS[0] + RESEND_DELAYS_MS[1] + 60_000);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(keys()).toEqual(["k-2", "k-2", "k-2"]);
  });

  it("never repeats a refusal", async () => {
    bffJson.mockRejectedValue(new ApiError({ status: 409, message: "PRODUCT_NOT_IN_ORDER" }));
    const { result: hook } = renderHook(() => useScanPick(), { wrapper });
    act(() => hook.current.mutate({ id: 7, operationKey: "k-3", barcode: "885" }));
    await wait(60_000);
    expect(bffJson).toHaveBeenCalledTimes(1);
  });
});
