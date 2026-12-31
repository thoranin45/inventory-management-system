import { z } from "zod";

/** POST /api/v1/auth/token  and  /api/v1/auth/login  -> { access_token, token_type } */
export const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().default("bearer"),
});
export type TokenResponse = z.infer<typeof tokenResponseSchema>;

/** GET /api/v1/auth/me -> UserMe (app/schemas/user_schema.py) */
export const userMeSchema = z.object({
  id: z.number(),
  username: z.string().nullable().default(null),
  role: z.string().nullable().default(null),
  is_active: z.boolean().default(true),
  /** Go-live G2: set by an admin's create/reset; the app sends the user to /change-password. */
  must_change_password: z.boolean().default(false),
  /** may see what people earn (/payroll) */
  can_see_pay: z.boolean().default(false),
});
export type UserMe = z.infer<typeof userMeSchema>;

/** Login form contract (client). */
export const loginInputSchema = z.object({
  username: z.string().trim().min(1, "Username is required"),
  password: z.string().min(1, "Password is required"),
});
export type LoginInput = z.infer<typeof loginInputSchema>;

/* ------------------------------------------------------------ passwords */

/** Mirrors app/core/password_policy.py (the backend re-checks everything). */
export const PASSWORD_MIN_CHARS = 10;
export const PASSWORD_MAX_BYTES = 72;

export const PASSWORD_MESSAGES = {
  required: "Password is required",
  tooShort: `Password must be at least ${PASSWORD_MIN_CHARS} characters`,
  tooLong: `Password must not exceed ${PASSWORD_MAX_BYTES} UTF-8 bytes`,
  currentRequired: "Current password is required",
  mismatch: "The two new passwords differ",
  sameAsCurrent: "New password must be different from the current password",
} as const;

const utf8Bytes = (value: string) => new TextEncoder().encode(value).length;

/** A password a person chooses: 10+ characters, at most 72 UTF-8 bytes, not blank. */
export const newPasswordField = z
  .string()
  .refine((v) => v.trim().length > 0, PASSWORD_MESSAGES.required)
  .refine((v) => v.trim().length === 0 || v.length >= PASSWORD_MIN_CHARS, PASSWORD_MESSAGES.tooShort)
  .refine((v) => utf8Bytes(v) <= PASSWORD_MAX_BYTES, PASSWORD_MESSAGES.tooLong);

/** Change-password form (client): the confirmation never leaves the browser. */
export const changePasswordFormSchema = z
  .object({
    current_password: z.string().min(1, PASSWORD_MESSAGES.currentRequired),
    new_password: newPasswordField,
    confirm_password: z.string(),
  })
  .superRefine((v, ctx) => {
    if (v.confirm_password !== v.new_password) {
      ctx.addIssue({ code: "custom", path: ["confirm_password"], message: PASSWORD_MESSAGES.mismatch });
    }
    if (v.current_password && v.new_password === v.current_password) {
      ctx.addIssue({ code: "custom", path: ["new_password"], message: PASSWORD_MESSAGES.sameAsCurrent });
    }
  });
export type ChangePasswordForm = z.infer<typeof changePasswordFormSchema>;

/** What the BFF route accepts and forwards to POST /api/v1/auth/change-password. */
export const changePasswordInputSchema = z.object({
  current_password: z.string().min(1).max(1024),
  new_password: z.string().min(1).max(1024),
});
export type ChangePasswordInput = z.infer<typeof changePasswordInputSchema>;
