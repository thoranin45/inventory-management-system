import { z } from "zod";

import { apiEnvelope } from "./common";
import { newPasswordField } from "./auth";

/**
 * Go-live G2: admin user management (GET/POST /users, PATCH /users/{id},
 * POST /users/{id}/reset-password). Mirrors UserOut / UserCreate /
 * UserUpdate / PasswordReset in app/schemas/user_schema.py.
 */

export const USER_ROLES = ["ADMIN", "WAREHOUSE", "CASHIER"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const userRowSchema = z.object({
  id: z.number(),
  username: z.string(),
  role: z.string(),
  is_active: z.boolean(),
  must_change_password: z.boolean(),
  password_changed_at: z.string().nullish(),
  /** may see what people earn (/payroll); admins only */
  can_see_pay: z.boolean().default(false),
});
export type UserRow = z.infer<typeof userRowSchema>;

export const usersEnvelope = apiEnvelope(z.array(userRowSchema));
export const userEnvelope = apiEnvelope(userRowSchema);

/** Same rule as the backend: stored lowercase, 3–50 of a-z 0-9 . _ -, starting with a letter or digit. */
export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,49}$/;
export const USERNAME_MESSAGE = "Use 3–50 characters: a–z, 0–9, dot, dash or underscore, starting with a letter or digit";
export const PASSWORD_IS_USERNAME = "Password must not be the same as the username";

export const createUserFormSchema = z
  .object({
    username: z
      .string()
      .transform((v) => v.trim().toLowerCase())
      .refine((v) => USERNAME_PATTERN.test(v), USERNAME_MESSAGE),
    role: z.enum(USER_ROLES),
    password: newPasswordField,
    must_change_password: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (v.password.trim().toLowerCase() === v.username) {
      ctx.addIssue({ code: "custom", path: ["password"], message: PASSWORD_IS_USERNAME });
    }
  });
export type CreateUserForm = z.input<typeof createUserFormSchema>;
export type CreateUserInput = z.output<typeof createUserFormSchema>;

export const resetPasswordFormSchema = z.object({
  new_password: newPasswordField,
  must_change_password: z.boolean(),
});
export type ResetPasswordInput = z.infer<typeof resetPasswordFormSchema>;

export interface UpdateUserInput {
  role?: UserRole;
  is_active?: boolean;
  can_see_pay?: boolean;
}

/** A readable temporary password: 12 characters, no look-alikes (0/O, 1/l/I). */
export function generateTemporaryPassword(random: (n: number) => number = cryptoRandom): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 12; i += 1) out += alphabet[random(alphabet.length)];
  return out;
}

function cryptoRandom(n: number): number {
  // Rejection sampling keeps every character equally likely.
  const limit = Math.floor(256 / n) * n;
  const buf = new Uint8Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % n;
  }
}
