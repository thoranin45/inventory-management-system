"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import * as Popover from "@radix-ui/react-popover";
import {
  ArrowLeft,
  BarChart3,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  HandCoins,
  Landmark,
  Layers,
  ShoppingCart,
  Truck,
  type LucideIcon,
} from "lucide-react";

import {
  NAV_GROUPS,
  SETTINGS_GROUPS,
  SETTINGS_HOME,
  groupNavItems,
  isNavActive,
  menuOf,
  visibleNavItems,
  type MainGroupKey,
  type NavItem,
} from "@/lib/nav";
import { isAdmin } from "@/lib/auth/permissions";
import { useSession } from "@/components/session-provider";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { SidebarSearch } from "./sidebar-search";
import { opensElsewhere, useNavMenu } from "./use-nav-menu";

type FoldingKey = Exclude<MainGroupKey, "overview">;

/** Group icons: one per folding group. */
const GROUP_ICON: Record<FoldingKey, LucideIcon> = {
  sales: ShoppingCart,
  receivables: HandCoins,
  purchasing: Truck,
  tasks: ClipboardCheck,
  inventory: Layers,
  accounting: Landmark,
  reports: BarChart3,
};

type FoldingGroup = { key: FoldingKey; label: string; items: NavItem[] };

/**
 * Sidebar: Dashboard, seven folding groups, and Settings pinned at the bottom.
 * Settings puts the settings menu in place of this one, with the way back on
 * top (the Owner's draft, 2026-12-25). On desktop the same menu narrows to icons
 * when collapsed — the column slides (see .wc-app in globals.css), labels fade,
 * and a group's icon opens its pages in a small panel beside it. On iPad it is
 * the full menu opened from the icon rail, with Search at the top.
 *
 * Folding: one group is open at a time, so the menu stays short. It is the
 * current page's group, and another one once its heading is pressed.
 */
export function SidebarNav({ onNavigate, collapsed = false }: { onNavigate?: () => void; collapsed?: boolean }) {
  const pathname = usePathname();
  const { user } = useSession();
  const t = useT();
  const admin = isAdmin(user.role);
  const items = visibleNavItems(admin);
  const { menu, moved, show, entryRef } = useNavMenu(pathname, admin);
  // The sidebar renders twice (persistent column + slide-over); unique ids
  // keep each group's aria-labelledby pointing at its own heading.
  const idPrefix = React.useId();

  const dashboard = items.find((n) => n.group === "overview");
  const groups: FoldingGroup[] = NAV_GROUPS.filter((g) => g.key !== "overview")
    .map((g) => ({ key: g.key as FoldingKey, label: t(g.labelKey), items: groupNavItems(items, g) }))
    .filter((g) => g.items.length > 0);
  const currentGroup = groups.find((g) => g.items.some((n) => isNavActive(pathname, n.href)))?.key ?? null;

  // today's tasks are open until the first page of another group
  const [open, setOpen] = React.useState<string | null>(currentGroup ?? "tasks");
  // moving to a page in a closed group opens it — adjust state during render
  // (React's "info from previous renders" pattern; no effect needed)
  const [seenGroup, setSeenGroup] = React.useState(currentGroup);
  if (currentGroup !== seenGroup) {
    setSeenGroup(currentGroup);
    if (currentGroup) setOpen(currentGroup);
  }

  const [fly, setFly] = React.useState<string | null>(null);
  if (!collapsed && fly !== null) setFly(null);

  return (
    <nav aria-label={t("nav.primary")} data-collapsed={collapsed || undefined} className="wc-nav @container h-full overflow-hidden">
      <div key={menu} data-menu={menu} data-moved={moved || undefined} className="wc-nav-menu flex h-full flex-col">
        {menu === "settings" ? (
          <div className="flex-none px-2 pt-[10px]">
            <button
              ref={entryRef}
              type="button"
              title={collapsed ? t("nav.backToMain") : undefined}
              onClick={() => show("main")}
              className={cn(ROW, "text-left text-[var(--accent)] hover:bg-[var(--surface-sunken)]")}
            >
              <ArrowLeft aria-hidden className="h-4 w-4 flex-none" />
              <span className="wc-nav-label truncate">{t("nav.backToMain")}</span>
            </button>
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden py-[10px] pl-2 [scrollbar-color:var(--border-strong)_transparent] [scrollbar-width:thin]">
          {/* In a low window opening a group brings a scrollbar, and the arrows must not
              move aside for it: the rows are as wide as the menu, not as what the
              scrollbar leaves of it. What it covers is cut off, not scrolled to. */}
          <div className="overflow-x-clip">
            <div className="flex w-[calc(100cqw-16px)] flex-col gap-[2px]">
              {/* Search (visible only < 1200px via CSS, never in the narrow menu) */}
              {collapsed || menu === "settings" ? null : (
                <div className="min-[1200px]:hidden">
                  <SidebarSearch className="mb-[10px]" />
                  <div className="wc-section-label px-[10px] pb-[6px] pt-[4px]">{t("nav.menu")}</div>
                </div>
              )}

              {menu === "settings" ? (
                <>
                  <NavLink item={SETTINGS_HOME} label={t(SETTINGS_HOME.labelKey)} active={pathname === SETTINGS_HOME.href} look="heading" onNavigate={onNavigate} />
                  {SETTINGS_GROUPS.map((g) => {
                    const headingId = `${idPrefix}-nav-${g.key}`;
                    return (
                      <div key={g.key} role="group" aria-labelledby={headingId} className="flex flex-col gap-[1px] pt-[10px]">
                        <div id={headingId} className="wc-nav-label whitespace-nowrap px-4 pb-[4px] text-[12px] font-medium text-[var(--muted)]">
                          {t(g.labelKey)}
                        </div>
                        {groupNavItems(items, g).map((n) => (
                          <NavLink key={n.key} item={n} label={t(n.labelKey)} active={isNavActive(pathname, n.href)} look="setting" onNavigate={onNavigate} />
                        ))}
                      </div>
                    );
                  })}
                </>
              ) : (
                <>
                  {dashboard ? (
                    <NavLink item={dashboard} label={t(dashboard.labelKey)} active={isNavActive(pathname, dashboard.href)} look="heading" onNavigate={onNavigate} />
                  ) : null}
                  {groups.map((g) => (
                    <NavGroup
                      key={g.key}
                      group={g}
                      headingId={`${idPrefix}-nav-${g.key}`}
                      pathname={pathname}
                      collapsed={collapsed}
                      open={!collapsed && open === g.key}
                      onToggle={() => setOpen(open === g.key ? null : g.key)}
                      flyOpen={collapsed && fly === g.key}
                      // a closing panel only clears itself: when another group's icon is
                      // clicked, the old panel's dismissal must not close the new one
                      onFly={(next) => setFly((cur) => (next ? g.key : cur === g.key ? null : cur))}
                      current={currentGroup === g.key}
                      labelOf={(n) => t(n.labelKey)}
                      onNavigate={() => {
                        setFly(null);
                        onNavigate?.();
                      }}
                    />
                  ))}
                </>
              )}
            </div>
          </div>
        </div>

        {admin && menu === "main" ? (
          <div className="flex-none border-t border-[var(--border)] p-2">
            <Link
              ref={entryRef}
              href={SETTINGS_HOME.href}
              title={collapsed ? t(SETTINGS_HOME.labelKey) : undefined}
              onClick={(e) => {
                if (opensElsewhere(e)) return;
                show("settings");
                onNavigate?.();
              }}
              className={cn(ROW, "text-[var(--foreground)] hover:bg-[var(--surface-sunken)]", menuOf(pathname) === "settings" && "bg-[var(--surface-sunken)]")}
            >
              <SETTINGS_HOME.icon aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
              <span className="wc-nav-label min-w-0 flex-1 truncate">{t(SETTINGS_HOME.labelKey)}</span>
              <ChevronRight aria-hidden className="wc-nav-label h-[14px] w-[14px] flex-none text-[var(--muted)]" />
            </Link>
          </div>
        ) : null}
      </div>
    </nav>
  );
}

/** A row that leads from one menu to the other. */
const ROW =
  "flex h-[38px] w-full flex-none items-center gap-[10px] whitespace-nowrap rounded-[var(--r-sm)] pl-4 pr-[10px] text-[13.5px] font-semibold transition-colors duration-[var(--dur-1)] max-[1023.98px]:h-11 max-[1023.98px]:text-[14px]";

function NavGroup({
  group,
  headingId,
  pathname,
  collapsed,
  open,
  onToggle,
  flyOpen,
  onFly,
  current,
  labelOf,
  onNavigate,
}: {
  group: FoldingGroup;
  headingId: string;
  pathname: string;
  collapsed: boolean;
  open: boolean;
  onToggle: () => void;
  flyOpen: boolean;
  onFly: (open: boolean) => void;
  current: boolean;
  labelOf: (n: NavItem) => string;
  onNavigate: () => void;
}) {
  const Icon = GROUP_ICON[group.key];
  const listId = `${headingId}-items`;
  const headRef = React.useRef<HTMLButtonElement>(null);

  return (
    <div role="group" aria-labelledby={headingId} className="flex flex-col pt-[4px]">
      <Popover.Root open={flyOpen} onOpenChange={onFly}>
        <Popover.Anchor asChild>
          <button
            ref={headRef}
            id={headingId}
            type="button"
            title={collapsed ? group.label : undefined}
            aria-expanded={collapsed ? flyOpen : open}
            aria-controls={collapsed ? undefined : listId}
            onClick={() => (collapsed ? onFly(!flyOpen) : onToggle())}
            data-current={collapsed && current ? "" : undefined}
            data-fly={flyOpen || undefined}
            className="wc-nav-group relative flex h-[38px] w-full flex-none items-center gap-[10px] whitespace-nowrap rounded-[var(--r-sm)] pl-4 pr-[10px] text-left text-[13.5px] font-semibold text-[var(--foreground)]"
          >
            <Icon aria-hidden className="wc-nav-group-icon h-4 w-4 flex-none" />
            <span className="wc-nav-label min-w-0 flex-1 truncate">{group.label}</span>
            <ChevronDown aria-hidden className="wc-nav-label wc-nav-chevron h-[14px] w-[14px] flex-none text-[var(--muted)]" data-open={open || undefined} />
          </button>
        </Popover.Anchor>
        <Popover.Portal>
          <Popover.Content
            side="right"
            align="start"
            sideOffset={10}
            collisionPadding={8}
            aria-label={group.label}
            className="wc-popover wc-nav-flyout z-[60] flex w-[232px] flex-col p-2"
            // the group icon toggles the panel itself; without this a click on it
            // would first close the panel (outside click) and then reopen it
            onInteractOutside={(e) => {
              if (headRef.current?.contains(e.target as Node)) e.preventDefault();
            }}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              // back to the icon, unless focus already moved on (e.g. to another group's panel)
              const now = document.activeElement;
              if (!now || now === document.body) headRef.current?.focus();
            }}
          >
            <div className="px-[10px] pb-2 pt-1 text-[12px] font-semibold text-[var(--muted)]">{group.label}</div>
            {group.items.map((n) => {
              const active = isNavActive(pathname, n.href);
              return (
                <Link
                  key={n.key}
                  href={n.href}
                  aria-current={active ? "page" : undefined}
                  onClick={onNavigate}
                  className={cn(
                    "flex h-9 items-center gap-2 rounded-[var(--r-sm)] px-[10px] text-[13px] text-[var(--foreground)]",
                    active ? "bg-[var(--accent-subtle)] font-semibold" : "hover:bg-[var(--surface-sunken)]",
                  )}
                >
                  <n.icon aria-hidden className={cn("h-4 w-4 flex-none text-[var(--muted)]", active && "text-[var(--accent)]")} />
                  <span className="truncate">{labelOf(n)}</span>
                </Link>
              );
            })}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      {/* the folding list: grid rows 0fr <-> 1fr slides it open; while closed
          (or in the narrow menu) it is inert, so its links are out of the tab
          order and hidden from assistive technology */}
      <div id={listId} className="wc-nav-fold" data-open={open || undefined} inert={!open}>
        <div className="min-h-0 overflow-hidden">
          <div className="wc-nav-fold-items flex flex-col gap-[1px] pb-1 pt-[1px]">
            {group.items.map((n) => (
              <NavLink key={n.key} item={n} label={labelOf(n)} active={isNavActive(pathname, n.href)} onNavigate={onNavigate} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function NavLink({
  item,
  label,
  active,
  look,
  onNavigate,
}: {
  item: Pick<NavItem, "href" | "icon">;
  label: string;
  active: boolean;
  /** a link that is in no folding group has an icon: like a group's heading, or a little lower for a setting */
  look?: "heading" | "setting";
  onNavigate?: () => void;
}) {
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      onClick={onNavigate}
      title={label}
      className={cn(
        "relative flex w-full flex-none items-center gap-[10px] whitespace-nowrap rounded-[var(--r-sm)] transition-colors duration-[var(--dur-1)] max-[1023.98px]:h-11 max-[1023.98px]:text-[14px]",
        look ? "pl-4 pr-[10px]" : "pl-[42px] pr-[10px]",
        look === "heading" ? "h-[38px] text-[13.5px] font-medium" : "h-[34px] text-[13px]",
        active
          ? "bg-[var(--accent-subtle)] font-semibold text-[var(--foreground)]"
          : "text-[var(--muted)] hover:bg-[var(--surface-sunken)] hover:text-[var(--foreground)]",
      )}
    >
      {active && !look ? (
        <span aria-hidden className="absolute inset-y-[9px] left-[23px] w-[3px] rounded-[2px] bg-[var(--accent)]" />
      ) : null}
      {look ? <item.icon aria-hidden className={cn("h-4 w-4 flex-none", active && "text-[var(--accent)]")} /> : null}
      <span className="wc-nav-label truncate">{label}</span>
    </Link>
  );
}
