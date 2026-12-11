"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import * as Popover from "@radix-ui/react-popover";
import {
  BarChart3,
  ChevronDown,
  ClipboardCheck,
  Layers,
  ShoppingCart,
  SlidersHorizontal,
  Truck,
  type LucideIcon,
} from "lucide-react";

import { NAV_GROUPS, groupNavItems, isNavActive, visibleNavItems, type NavGroupKey, type NavItem } from "@/lib/nav";
import { isAdmin } from "@/lib/auth/permissions";
import { useSession } from "@/components/session-provider";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { SidebarSearch } from "./sidebar-search";

/** Group icons (the design canvas): one per folding group. */
const GROUP_ICON: Record<Exclude<NavGroupKey, "overview">, LucideIcon> = {
  tasks: ClipboardCheck,
  inventory: Layers,
  sales: ShoppingCart,
  purchasing: Truck,
  reports: BarChart3,
  settings: SlidersHorizontal,
};

type FoldingGroup = { key: Exclude<NavGroupKey, "overview">; label: string; items: NavItem[] };

/**
 * Sidebar (UI pack 2, the Owner's design canvas): Dashboard, then six folding
 * groups. On desktop the same menu narrows to icons when collapsed — the
 * column slides (see .wc-app in globals.css), labels fade, and a group's icon
 * opens its pages in a small panel beside it. On iPad it is the full menu
 * opened from the icon rail, with Search at the top.
 *
 * Folding: the group holding the current page is open, and opens again when
 * you move to a page in a closed group; any group can be opened or closed.
 */
export function SidebarNav({ onNavigate, collapsed = false }: { onNavigate?: () => void; collapsed?: boolean }) {
  const pathname = usePathname();
  const { user } = useSession();
  const t = useT();
  const items = visibleNavItems(isAdmin(user.role));
  // The sidebar renders twice (persistent column + slide-over); unique ids
  // keep each group's aria-labelledby pointing at its own heading.
  const idPrefix = React.useId();

  const dashboard = items.find((n) => n.group === "overview");
  const groups: FoldingGroup[] = NAV_GROUPS.filter((g) => g.key !== "overview")
    .map((g) => ({ key: g.key as FoldingGroup["key"], label: t(g.labelKey), items: groupNavItems(items, g.key) }))
    .filter((g) => g.items.length > 0);
  const currentGroup = groups.find((g) => g.items.some((n) => isNavActive(pathname, n.href)))?.key ?? null;

  const [open, setOpen] = React.useState<Set<string>>(() => new Set(["tasks", ...(currentGroup ? [currentGroup] : [])]));
  // moving to a page in a closed group opens it — adjust state during render
  // (React's "info from previous renders" pattern; no effect needed)
  const [seenGroup, setSeenGroup] = React.useState(currentGroup);
  if (currentGroup !== seenGroup) {
    setSeenGroup(currentGroup);
    if (currentGroup && !open.has(currentGroup)) setOpen(new Set(open).add(currentGroup));
  }
  const toggle = (key: string) => {
    const next = new Set(open);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setOpen(next);
  };

  const [fly, setFly] = React.useState<string | null>(null);
  if (!collapsed && fly !== null) setFly(null);

  return (
    <nav
      aria-label={t("nav.primary")}
      data-collapsed={collapsed || undefined}
      className="wc-nav flex h-full flex-col gap-[2px] overflow-y-auto overflow-x-hidden p-[10px_8px]"
    >
      {/* Search (visible only < 1200px via CSS, never in the narrow menu) */}
      {collapsed ? null : (
        <div className="min-[1200px]:hidden">
          <SidebarSearch className="mb-[10px]" />
          <div className="wc-section-label px-[10px] pb-[6px] pt-[4px]">{t("nav.menu")}</div>
        </div>
      )}

      {dashboard ? (
        <NavLink item={dashboard} label={t(dashboard.labelKey)} active={isNavActive(pathname, dashboard.href)} top onNavigate={onNavigate} />
      ) : null}

      {groups.map((g) => (
        <NavGroup
          key={g.key}
          group={g}
          headingId={`${idPrefix}-nav-${g.key}`}
          pathname={pathname}
          collapsed={collapsed}
          open={!collapsed && open.has(g.key)}
          onToggle={() => toggle(g.key)}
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
    </nav>
  );
}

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
  top,
  onNavigate,
}: {
  item: NavItem;
  label: string;
  active: boolean;
  /** a top-level link (Dashboard): icon + label like a group heading */
  top?: boolean;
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
        top ? "h-[38px] pl-4 text-[13.5px] font-medium" : "h-[34px] pl-[42px] pr-[10px] text-[13px]",
        active
          ? "bg-[var(--accent-subtle)] font-semibold text-[var(--foreground)]"
          : "text-[var(--muted)] hover:bg-[var(--surface-sunken)] hover:text-[var(--foreground)]",
      )}
    >
      {active && !top ? (
        <span aria-hidden className="absolute inset-y-[9px] left-[23px] w-[3px] rounded-[2px] bg-[var(--accent)]" />
      ) : null}
      {top ? <item.icon aria-hidden className={cn("h-4 w-4 flex-none", active && "text-[var(--accent)]")} /> : null}
      <span className="wc-nav-label truncate">{label}</span>
    </Link>
  );
}
