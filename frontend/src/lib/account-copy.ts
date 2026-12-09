import { PASSWORD_MESSAGES } from "@/lib/api/schemas/auth";
import { USERNAME_MESSAGE } from "@/lib/api/schemas/users";
import type { MessageKey, MessageVars } from "@/lib/i18n/translate";

/**
 * Go-live G2 — the backend and form messages of the password and user screens,
 * shown in the user's language. Backend wording comes from
 * app/core/password_policy.py, app/services/user_admin_service.py and the rate
 * limiter; form wording from lib/api/schemas/{auth,users}.ts. Anything else is
 * shown as sent.
 */

type T = (key: MessageKey, vars?: MessageVars) => string;

export const ACCOUNT_MESSAGE_KEY: Record<string, MessageKey> = {
  // backend
  "Current password is incorrect": "account.errCurrentWrong",
  "Password must not be blank": "account.errRequired",
  "Password must be at least 10 characters": "account.errTooShort",
  "Password must not exceed 72 UTF-8 bytes": "account.errTooLong",
  "Password must not be the same as the username": "account.errSameAsUsername",
  "New password must be different from the current password": "account.errSameAsCurrent",
  "Too many requests": "account.errTooMany",
  "Username already exists": "users.errExists",
  "You cannot change your own role or status": "users.errSelf",
  "Use Change password for your own account": "users.errSelfReset",
  "User not found": "users.errNotFound",
  "Admin permission required": "users.errAdminRequired",
  // forms (some share the backend wording above)
  [PASSWORD_MESSAGES.required]: "account.errRequired",
  [PASSWORD_MESSAGES.currentRequired]: "account.errCurrentRequired",
  [PASSWORD_MESSAGES.mismatch]: "account.errMismatch",
  [USERNAME_MESSAGE]: "users.errUsername",
};

/** The message in the current language, or as sent when it is not one of ours. */
export function accountMessageText(t: T, message: string | undefined | null): string {
  if (!message) return t("common.somethingWrong");
  const key = ACCOUNT_MESSAGE_KEY[message];
  if (key) return t(key);
  // pydantic's 422 wording for the username rule (app/schemas/user_schema.py)
  if (/^Value error, Username must be/.test(message)) return t("users.errUsername");
  return message;
}
