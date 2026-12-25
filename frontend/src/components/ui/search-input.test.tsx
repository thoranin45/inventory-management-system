import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SearchInput } from "./search-input";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const type = (text: string) => fireEvent.change(screen.getByRole("searchbox"), { target: { value: text } });

describe("SearchInput", () => {
  it("commits once, after the typing stops", () => {
    const onCommit = vi.fn();
    render(<SearchInput value="" onCommit={onCommit} />);
    type("SO-0");
    act(() => void vi.advanceTimersByTime(200));
    type("SO-01");
    act(() => void vi.advanceTimersByTime(200));
    expect(onCommit).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(50));
    expect(onCommit.mock.calls).toEqual([["SO-01"]]);
  });

  it("commits at once when the box is left, so nothing changes the address while a result opens", () => {
    const onCommit = vi.fn();
    render(<SearchInput value="" onCommit={onCommit} />);
    type("SO-01");
    fireEvent.blur(screen.getByRole("searchbox"));
    expect(onCommit.mock.calls).toEqual([["SO-01"]]);
    act(() => void vi.advanceTimersByTime(1000));
    fireEvent.blur(screen.getByRole("searchbox"));
    expect(onCommit).toHaveBeenCalledTimes(1);
  });
});
