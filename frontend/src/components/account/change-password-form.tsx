"use client";

import * as React from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { accountMessageText } from "@/lib/account-copy";
import { bffJson } from "@/lib/api/browser";
import { isApiError } from "@/lib/api/errors";
import { apiEnvelope } from "@/lib/api/schemas/common";
import {
  changePasswordFormSchema,
  userMeSchema,
  type ChangePasswordForm as FormValues,
  type UserMe,
} from "@/lib/api/schemas/auth";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";

const changedEnvelope = apiEnvelope(z.object({ user: userMeSchema }));

export const passwordFieldClass =
  "h-[38px] w-full rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--surface)] px-[10px] text-[14px] text-[var(--foreground)] outline-hidden transition-colors focus-visible:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)] max-[1023.98px]:h-11";

/** Backend messages that belong under the "new password" field rather than the form. */
const NEW_PASSWORD_ERRORS = new Set([
  "Password must not be blank",
  "Password must be at least 10 characters",
  "Password must not exceed 72 UTF-8 bytes",
  "Password must not be the same as the username",
  "New password must be different from the current password",
]);

/**
 * Go-live G2: change your own password (the user menu's dialog and the forced
 * /change-password screen). Posts to the BFF, which swaps the session cookie
 * for the new token FastAPI returns; every other session of the user ends.
 */
export function ChangePasswordForm({
  onDone,
  currentLabel,
  autoFocus = false,
}: {
  onDone: (user: UserMe) => void;
  /** "Current password" by default; the forced screen says "Temporary password". */
  currentLabel?: string;
  autoFocus?: boolean;
}) {
  const t = useT();
  const [formError, setFormError] = React.useState<{ message: string; requestId?: string } | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(changePasswordFormSchema),
    defaultValues: { current_password: "", new_password: "", confirm_password: "" },
  });

  async function onSubmit(values: FormValues) {
    setFormError(null);
    try {
      const env = await bffJson("/api/auth/change-password", changedEnvelope, {
        method: "POST",
        json: { current_password: values.current_password, new_password: values.new_password },
      });
      onDone(env.data.user);
    } catch (error) {
      const message = isApiError(error) ? error.userMessage : undefined;
      if (message === "Current password is incorrect") {
        setError("current_password", { message });
        return;
      }
      if (message && NEW_PASSWORD_ERRORS.has(message)) {
        setError("new_password", { message });
        return;
      }
      setFormError({
        message: accountMessageText(t, message),
        requestId: isApiError(error) ? error.requestId : undefined,
      });
    }
  }

  const field = (
    name: keyof FormValues,
    label: string,
    autoComplete: "current-password" | "new-password",
    hint?: string,
  ) => {
    const id = `change-password-${name}`;
    const error = errors[name]?.message;
    const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
    return (
      <div className="flex flex-col gap-[5px]">
        <label htmlFor={id} className="text-[12px] font-medium">
          {label}
        </label>
        <input
          id={id}
          type="password"
          autoComplete={autoComplete}
          autoFocus={autoFocus && name === "current_password"}
          aria-invalid={!!error}
          aria-describedby={describedBy}
          className={cn(passwordFieldClass, error && "border-[var(--danger)]")}
          {...register(name)}
        />
        {error ? (
          <span id={`${id}-error`} className="text-[11.5px] text-[var(--danger)]">
            {accountMessageText(t, error)}
          </span>
        ) : hint ? (
          <span id={`${id}-hint`} className="text-[11.5px] text-[var(--faint)]">
            {hint}
          </span>
        ) : null}
      </div>
    );
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-4" noValidate>
      {field("current_password", currentLabel ?? t("account.currentPassword"), "current-password")}
      {field("new_password", t("account.newPassword"), "new-password", t("account.passwordHint"))}
      {field("confirm_password", t("account.confirmPassword"), "new-password")}

      {formError ? (
        <div
          role="alert"
          className="flex flex-col gap-1 rounded-[var(--r-sm)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[var(--danger-subtle)] px-3 py-2 text-[12px] text-[var(--danger)]"
        >
          <span>{formError.message}</span>
          {formError.requestId ? (
            <span className="text-[11px] text-[var(--muted)]">
              {t("common.requestId")} <span className="mono select-all">{formError.requestId}</span>
            </span>
          ) : null}
        </div>
      ) : null}

      <Button type="submit" variant="primary" size="lg" disabled={isSubmitting} className="w-full">
        {isSubmitting ? t("account.saving") : t("account.save")}
      </Button>
    </form>
  );
}
