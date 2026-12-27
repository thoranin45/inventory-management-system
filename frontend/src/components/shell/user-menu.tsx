"use client";

import * as React from "react";
import Link from "next/link";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { KeyRound, Languages, LogOut, UserCog } from "lucide-react";

import { ChangePasswordDialog } from "@/components/account/change-password-dialog";
import { useSession } from "@/components/session-provider";
import { isAdmin, isCashier } from "@/lib/auth/permissions";
import type { Locale } from "@/lib/i18n/config";
import { cn } from "@/lib/utils";
import { LANGUAGE_OPTION, LANGUAGE_OPTIONS, LANGUAGE_TRACK, LanguageThumb, useLanguageChoice } from "./language-switch";

const ITEM =
  "flex min-h-9 cursor-pointer select-none items-center gap-2 rounded-[var(--r-sm)] px-2 text-[13px] text-[var(--foreground)] outline-none data-[highlighted]:bg-[var(--surface-sunken)] max-[1023.98px]:min-h-11";

/**
 * Go-live G2 (closes UI-QA G11): the account button opens a menu with the
 * signed-in name and role, Change password, Users (Admin), the language
 * and Sign out.
 * The trigger keeps its "Signed in as {name}" accessible name.
 */
export function UserMenu() {
  const { user, logout } = useSession();
  const { locale, t, choose } = useLanguageChoice();
  const [passwordOpen, setPasswordOpen] = React.useState(false);
  const admin = isAdmin(user.role);
  const name = user.username ?? t("shell.user");
  const initials =
    (user.username ?? "?")
      .split(/[.\s_-]+/)
      .map((s) => s[0])
      .filter(Boolean)
      .slice(0, 2)
      .join("")
      .toUpperCase() || "?";

  return (
    <>
      {/* Not modal: the Change password dialog opens as the menu closes, and a
          modal menu would leave its pointer-events lock on the page. */}
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            className="flex h-8 flex-none items-center gap-2 rounded-[var(--r-sm)] px-2 text-[13px] text-[var(--foreground)] hover:bg-[var(--surface-sunken)] focus-visible:outline-2 focus-visible:outline-[var(--focus)] data-[state=open]:bg-[var(--surface-sunken)] max-[1023.98px]:h-11"
            aria-label={t("shell.signedInAs", { name })}
          >
            {/* Avatar: decorative, like a picture. The initials are drawn by CSS (::after)
                instead of being text, because visible text inside a button must be part of
                its accessible name (WCAG 2.5.3), and "WA" is not a label. */}
            <span
              aria-hidden
              data-initials={initials}
              className="grid h-[22px] w-[22px] flex-none place-items-center rounded-[var(--r-full)] bg-[var(--accent-subtle)] text-[10px] font-bold text-[var(--accent)] after:content-[attr(data-initials)]"
            />
            <span className="max-[1199.98px]:hidden">{user.username ?? t("shell.account")}</span>
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            sideOffset={6}
            collisionPadding={8}
            className="wc-menu z-[70] min-w-[220px] max-w-[calc(100vw-16px)] rounded-[var(--r-md)] border border-[var(--border-strong)] bg-[var(--surface-raised)] p-1 shadow-[var(--shadow-lg)]"
          >
            <DropdownMenu.Label className="px-2 py-[6px]">
              <span className="block truncate text-[13px] font-semibold text-[var(--foreground)]">{name}</span>
              <span className="block text-[11.5px] text-[var(--muted)]">
                {admin ? t("account.roleAdmin") : isCashier(user.role) ? t("account.roleCashier") : t("account.roleWarehouse")}
              </span>
            </DropdownMenu.Label>
            <DropdownMenu.Separator className="my-1 h-px bg-[var(--border)]" />
            <DropdownMenu.Item className={ITEM} onSelect={() => setPasswordOpen(true)}>
              <KeyRound aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
              {t("account.changePassword")}
            </DropdownMenu.Item>
            {admin ? (
              <DropdownMenu.Item asChild className={ITEM}>
                <Link href="/users">
                  <UserCog aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
                  {t("account.manageUsers")}
                </Link>
              </DropdownMenu.Item>
            ) : null}
            <DropdownMenu.Separator className="my-1 h-px bg-[var(--border)]" />
            <div className="flex min-h-9 items-center gap-2 px-2 text-[13px] text-[var(--foreground)]">
              <Languages aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
              <span className="flex-1">{t("shell.language")}</span>
              <DropdownMenu.RadioGroup
                value={locale}
                onValueChange={(next) => void choose(next as Locale)}
                aria-label={t("shell.language")}
                className={LANGUAGE_TRACK}
              >
                <LanguageThumb locale={locale} />
                {LANGUAGE_OPTIONS.map((o) => (
                  <DropdownMenu.RadioItem
                    key={o.value}
                    value={o.value}
                    lang={o.value}
                    onSelect={(e) => e.preventDefault()}
                    className={cn(
                      LANGUAGE_OPTION,
                      "outline-none data-[highlighted]:outline-2 data-[highlighted]:outline-[var(--focus)] data-[state=checked]:text-[var(--foreground)]",
                    )}
                  >
                    {o.label}
                  </DropdownMenu.RadioItem>
                ))}
              </DropdownMenu.RadioGroup>
            </div>
            <DropdownMenu.Separator className="my-1 h-px bg-[var(--border)]" />
            <DropdownMenu.Item className={ITEM} onSelect={() => void logout()}>
              <LogOut aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
              {t("account.signOut")}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} />
    </>
  );
}
