import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { FoldSection } from "./fold";

const inside = () => screen.getByRole("textbox").closest("[inert]");

it("what is folded away can't be reached until it is opened", async () => {
  render(
    <FoldSection label="Notes" value="call first">
      <input />
    </FoldSection>,
  );
  const button = screen.getByRole("button", { name: "Notes call first" });
  expect(button).toHaveAttribute("aria-expanded", "false");
  expect(inside()).not.toBeNull();
  await userEvent.click(button);
  expect(button).toHaveAttribute("aria-expanded", "true");
  expect(button).toHaveAccessibleName("Notes"); // the value is in the box now
  expect(inside()).toBeNull();
  await userEvent.click(button);
  expect(inside()).not.toBeNull();
});

it("opened at the foot of a box, it comes into view", async () => {
  const original = Element.prototype.scrollIntoView;
  const seen = vi.fn();
  Element.prototype.scrollIntoView = seen;
  try {
    render(
      <FoldSection label="Notes">
        <input />
      </FoldSection>,
    );
    const button = screen.getByRole("button", { name: "Notes" });
    await userEvent.click(button);
    await waitFor(() => expect(seen).toHaveBeenCalledWith({ block: "nearest", behavior: "instant" }));
    expect(seen.mock.contexts[0]).toContainElement(screen.getByRole("textbox"));
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

it("a mistake in it opens it", () => {
  const section = (forced: boolean) => (
    <FoldSection label="Notes" forced={forced}>
      <input />
    </FoldSection>
  );
  const { rerender } = render(section(false));
  rerender(section(true));
  expect(screen.getByRole("button", { name: "Notes" })).toHaveAttribute("aria-expanded", "true");
  expect(inside()).toBeNull();
});
