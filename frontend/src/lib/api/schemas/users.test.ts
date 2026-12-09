import { describe, expect, it } from "vitest";

import { changePasswordFormSchema, PASSWORD_MESSAGES, userMeSchema } from "./auth";
import {
  createUserFormSchema,
  generateTemporaryPassword,
  PASSWORD_IS_USERNAME,
  resetPasswordFormSchema,
  USERNAME_MESSAGE,
} from "./users";

function issueFor(result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }, field: string) {
  return result.error?.issues.find((i) => i.path[0] === field)?.message;
}

describe("G2 change-password form (mirrors app/core/password_policy.py)", () => {
  const ok = { current_password: "old-password", new_password: "brand-new-pass", confirm_password: "brand-new-pass" };

  it("accepts a valid change, including a Thai password", () => {
    expect(changePasswordFormSchema.safeParse(ok).success).toBe(true);
    const thai = "รหัสผ่านไทยยาวพอ";
    expect(changePasswordFormSchema.safeParse({ ...ok, new_password: thai, confirm_password: thai }).success).toBe(true);
  });

  it.each([
    ["current_password", { ...ok, current_password: "" }, PASSWORD_MESSAGES.currentRequired],
    ["new_password", { ...ok, new_password: "short-pw1", confirm_password: "short-pw1" }, PASSWORD_MESSAGES.tooShort],
    ["new_password", { ...ok, new_password: "          ", confirm_password: "          " }, PASSWORD_MESSAGES.required],
    ["new_password", { ...ok, new_password: "ก".repeat(25), confirm_password: "ก".repeat(25) }, PASSWORD_MESSAGES.tooLong],
    ["confirm_password", { ...ok, confirm_password: "brand-new-pasS" }, PASSWORD_MESSAGES.mismatch],
    ["new_password", { ...ok, new_password: "old-password", confirm_password: "old-password" }, PASSWORD_MESSAGES.sameAsCurrent],
  ])("refuses %s: %j", (field, values, message) => {
    expect(issueFor(changePasswordFormSchema.safeParse(values), field)).toBe(message);
  });

  it("uses the backend's exact wording for the rules both sides check", () => {
    expect(PASSWORD_MESSAGES.tooShort).toBe("Password must be at least 10 characters");
    expect(PASSWORD_MESSAGES.tooLong).toBe("Password must not exceed 72 UTF-8 bytes");
    expect(PASSWORD_MESSAGES.sameAsCurrent).toBe("New password must be different from the current password");
  });
});

describe("G2 create-user form (mirrors app/schemas/user_schema.py)", () => {
  const base = { username: "  Somchai.W ", role: "WAREHOUSE" as const, password: "temp-pass-2026", must_change_password: true };

  it("trims and lowercases the username", () => {
    const parsed = createUserFormSchema.parse(base);
    expect(parsed).toEqual({ ...base, username: "somchai.w" });
  });

  it.each(["ab", "สมชาย", "has space", "_leading", "x".repeat(51)])("refuses the username %j", (username) => {
    expect(issueFor(createUserFormSchema.safeParse({ ...base, username }), "username")).toBe(USERNAME_MESSAGE);
  });

  it("refuses a password equal to the username, and an unknown role", () => {
    expect(
      issueFor(createUserFormSchema.safeParse({ ...base, username: "somchai.wh", password: "Somchai.WH" }), "password"),
    ).toBe(PASSWORD_IS_USERNAME);
    expect(createUserFormSchema.safeParse({ ...base, role: "VIEWER" }).success).toBe(false);
  });

  it("reset form applies the same password rule", () => {
    expect(resetPasswordFormSchema.safeParse({ new_password: "tiny", must_change_password: true }).success).toBe(false);
    expect(resetPasswordFormSchema.safeParse({ new_password: "temp-pass-2026", must_change_password: false }).success).toBe(true);
  });
});

describe("generateTemporaryPassword", () => {
  it("makes 12 readable characters that pass the password rule", () => {
    for (let i = 0; i < 50; i += 1) {
      const pw = generateTemporaryPassword();
      expect(pw).toMatch(/^[a-km-np-zA-HJ-NP-Z2-9]{12}$/);
      expect(resetPasswordFormSchema.safeParse({ new_password: pw, must_change_password: true }).success).toBe(true);
    }
  });

  it("draws from the random source it is given", () => {
    expect(generateTemporaryPassword(() => 0)).toBe("aaaaaaaaaaaa");
  });
});

describe("userMeSchema", () => {
  it("defaults must_change_password to false for an older backend", () => {
    expect(userMeSchema.parse({ id: 1, username: "admin", role: "ADMIN", is_active: true }).must_change_password).toBe(false);
  });
});
