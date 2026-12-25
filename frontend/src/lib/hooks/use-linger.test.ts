import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useLinger } from "./use-linger";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const start = (open: boolean) => renderHook((p: { open: boolean }) => useLinger(p.open), { initialProps: { open } });

it("stays while its dialog fades out, and is gone after that", () => {
  const { result, rerender } = start(false);
  expect(result.current).toBe(0);
  rerender({ open: true });
  expect(result.current).toBe(1);
  rerender({ open: false });
  expect(result.current).toBe(1);
  act(() => void vi.advanceTimersByTime(1000));
  expect(result.current).toBe(0);
});

it("is a new one each time it opens, also while the last one is still leaving", () => {
  const { result, rerender } = start(true);
  expect(result.current).toBe(1);
  rerender({ open: false });
  rerender({ open: true });
  expect(result.current).toBe(2);
  act(() => void vi.advanceTimersByTime(1000)); // the leaving that was called off does not end it
  expect(result.current).toBe(2);
});
