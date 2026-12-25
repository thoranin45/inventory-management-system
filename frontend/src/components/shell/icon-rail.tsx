"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeft, Menu } from "lucide-react";

import { useSession } from "@/components/session-provider";
import { isAdmin } from "@/lib/auth/permissions";
import { useT } from "@/lib/i18n/client";
import { NAV_GROUPS, SETTINGS_GROUPS, SETTINGS_HOME, groupNavItems, isNavActive, menuOf, visibleNavItems, type NavItem } from "@/lib/nav";
import { cn } from "@/lib/utils";
import { opensElsewhere, useNavMenu } from "./use-nav-menu";

const RAIL_ITEM =
  "relative grid h-11 w-12 flex-none place-items-center rounded-[var(--r-sm)] transition-colors duration-[var(--dur-1)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus)]";

const IDLE = "text-[var(--muted)] hover:bg-[var(--surface-sunken)] hover:text-[var(--foreground)]";

function RailLink({ item, label, active }: { item: Pick<NavItem, "href" | "icon">; label: string; active: boolean }) {
  return (
    <Link
      href={item.href}
      aria-label={label}
      title={label}
      aria-current={active ? "page" : undefined}
      className={cn(RAIL_ITEM, active ? "bg-[var(--accent-subtle)] text-[var(--accent)]" : IDLE)}
    >
      <item.icon aria-hidden className="h-5 w-5" />
    </Link>
  );
}

/**
 * Concept B iPad icon rail (frozen showroom `.rail`): 76 px column, 48×44
 * icon items with an accessible name and a tooltip, a hairline between
 * sections, and an "expand" item on top that opens the full labelled menu.
 * Same role-filtered items, and the same two menus, as the sidebar. Visible
 * 768–1023.98 px.
 */
export function IconRail({ onExpand, expanded }: { onExpand: () => void; expanded: boolean }) {
  const pathname = usePathname();
  const { user } = useSession();
  const t = useT();
  const admin = isAdmin(user.role);
  const items = visibleNavItems(admin);
  const { menu, moved, show, entryRef } = useNavMenu(pathname, admin);

  return (
    <nav aria-label={t("nav.primary")} className="flex w-full flex-col items-center gap-1 py-[14px]">
      <button
        type="button"
        onClick={onExpand}
        aria-label={t("shell.expandMenu")}
        aria-expanded={expanded}
        title={t("shell.expandMenu")}
        className={cn(RAIL_ITEM, IDLE)}
      >
        <Menu aria-hidden className="h-5 w-5" />
      </button>
      <div key={menu} data-menu={menu} data-moved={moved || undefined} className="wc-nav-menu flex w-full flex-col items-center gap-1">
        {menu === "settings" ? (
          <>
            <button
              ref={entryRef}
              type="button"
              onClick={() => show("main")}
              aria-label={t("nav.backToMain")}
              title={t("nav.backToMain")}
              className={cn(RAIL_ITEM, "text-[var(--accent)] hover:bg-[var(--surface-sunken)]")}
            >
              <ArrowLeft aria-hidden className="h-5 w-5" />
            </button>
            <RailLink item={SETTINGS_HOME} label={t(SETTINGS_HOME.labelKey)} active={pathname === SETTINGS_HOME.href} />
          </>
        ) : null}
        {(menu === "settings" ? SETTINGS_GROUPS : NAV_GROUPS).map((g) => {
          const groupItems = groupNavItems(items, g);
          if (groupItems.length === 0) return null;
          return (
            <React.Fragment key={g.key}>
              <span aria-hidden className="my-1 h-px w-7 flex-none bg-[var(--border)]" />
              {groupItems.map((n) => (
                <RailLink key={n.key} item={n} label={t(n.labelKey)} active={isNavActive(pathname, n.href)} />
              ))}
            </React.Fragment>
          );
        })}
        {admin && menu === "main" ? (
          // in reach at all times: the pages above are more than the screen holds
          <div className="sticky bottom-0 -mb-[14px] mt-1 flex w-full justify-center border-t border-[var(--border)] bg-[var(--surface)] py-2">
            <Link
              ref={entryRef}
              href={SETTINGS_HOME.href}
              aria-label={t(SETTINGS_HOME.labelKey)}
              title={t(SETTINGS_HOME.labelKey)}
              onClick={(e) => {
                if (!opensElsewhere(e)) show("settings");
              }}
              className={cn(RAIL_ITEM, IDLE, menuOf(pathname) === "settings" && "bg-[var(--surface-sunken)]")}
            >
              <SETTINGS_HOME.icon aria-hidden className="h-5 w-5" />
            </Link>
          </div>
        ) : null}
      </div>
    </nav>
  );
}
