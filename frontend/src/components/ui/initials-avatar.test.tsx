import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";

import { InitialsAvatar, initialsOf } from "./initials-avatar";

describe("initialsOf", () => {
  it.each([
    ["Green Leaf Café", "GL"],
    ["DEMO Retail Partner", "DR"],
    ["acme", "A"],
    ["บริษัท ครัวไทยโฮลเซล จำกัด", "ค"],
    ["ร้านสมใจมินิมาร์ท", "ส"],
    ["ห้างหุ้นส่วนจำกัด เจริญพาณิชย์", "จ"], // leading vowel เ is skipped for its consonant
    ["ไทยซัพพลาย", "ท"],
    ["", "?"],
    [null, "?"],
  ])("%s -> %s", (name, initials) => {
    expect(initialsOf(name)).toBe(initials);
  });

  it("the avatar is decorative: hidden from screen readers (the name is beside it)", () => {
    const { container } = render(<InitialsAvatar name="Green Leaf Café" />);
    expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
    expect(container.textContent).toBe("GL");
  });
});
