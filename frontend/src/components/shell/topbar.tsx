"use client";

import Link from "next/link";
import { Bell, Search } from "lucide-react";

import { useCommandPalette } from "@/components/command-palette";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { BrandMark } from "./brand-mark";
import { Breadcrumbs } from "./breadcrumbs";
import { LanguageSwitch } from "./language-switch";
import { SidebarToggle } from "./sidebar-toggle";
import { ThemeToggle } from "./theme-toggle";
import { UserMenu } from "./user-menu";

const ICON_BTN =
  "grid h-8 w-8 flex-none place-items-center rounded-[var(--r-sm)] text-[var(--muted)] hover:bg-[var(--surface-sunken)] hover:text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-[var(--focus)] max-[1023.98px]:h-11 max-[1023.98px]:w-11";

/**
 * Concept B header (frozen showroom): breadcrumbs, command search, language
 * switch, notifications, theme and the account menu. Full navigation lives in the
 * sidebar (desktop), icon rail (iPad) and bottom bar (phone).
 */
export function Topbar() {
  const { openPalette } = useCommandPalette();
  const t = useT();

  return (
    <header className="z-30 flex min-w-0 items-center gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-4 max-[767.98px]:gap-1 max-[767.98px]:px-3">
      <SidebarToggle className="-ml-1" />
      <Link href="/dashboard" aria-label={t("shell.homeLink")} className="flex flex-none items-center">
        {/* mark always; wordmark from tablet up */}
        <BrandMark variant="full" className="max-[767.98px]:[&>span:last-child]:hidden" />
      </Link>

      <Breadcrumbs className="ml-2 max-[767.98px]:hidden" />

      <span className="flex-1" />

      {/* Desktop command search (>= 1200px); below that an icon opens the same palette.
          Its accessible name is the visible text, so voice control users can say what
          they see; the shortcut is announced through aria-keyshortcuts. */}
      <button
        type="button"
        onClick={openPalette}
        aria-keyshortcuts="Control+K"
        className="hidden min-[1200px]:flex h-8 w-[300px] flex-none items-center gap-[9px] rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--bg)] px-[10px] text-[13px] text-[var(--faint)] transition-colors duration-[var(--dur-1)] hover:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
      >
        <Search aria-hidden className="h-[14px] w-[14px] flex-none" />
        <span className="truncate">{t("shell.searchPlaceholder")}</span>
        <kbd
          aria-hidden
          className="ml-auto rounded-[var(--r-sm)] border border-[var(--border-strong)] px-[6px] text-[11px] text-[var(--muted)]"
        >
          Ctrl K
        </kbd>
      </button>
      <button type="button" onClick={openPalette} aria-label={t("shell.openPalette")} className={cn(ICON_BTN, "min-[1200px]:hidden")}>
        <Search aria-hidden className="h-4 w-4" />
      </button>

      <LanguageSwitch />

      <button type="button" aria-label={t("shell.notifications")} className={ICON_BTN}>
        <Bell aria-hidden className="h-4 w-4" />
      </button>

      <ThemeToggle className="max-[1023.98px]:h-11 max-[1023.98px]:w-11" />

      <UserMenu />
    </header>
  );
}
