"use client";

import { PanelLeftClose, PanelLeftOpen } from "lucide-react";

import { useT } from "@/lib/i18n/client";
import { setSidebarCollapsed, useSidebarCollapsed } from "@/lib/sidebar-pref";
import { cn } from "@/lib/utils";

/**
 * UI pack 1: the desktop menu toggle sits at the top left, beside the logo,
 * so it is always in reach (it used to be at the bottom of the sidebar, below
 * a scroll on smaller screens). One button folds the menu to the icon rail and
 * unfolds it again; the choice is remembered per browser (lib/sidebar-pref).
 * Desktop only: on iPad the rail's own first item opens the menu.
 */
export function SidebarToggle({ className }: { className?: string }) {
  const t = useT();
  const collapsed = useSidebarCollapsed();
  const label = collapsed ? t("shell.expandMenu") : t("shell.collapseMenu");
  const Icon = collapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <button
      type="button"
      onClick={() => setSidebarCollapsed(!collapsed)}
      aria-label={label}
      aria-expanded={!collapsed}
      title={label}
      className={cn(
        "hidden h-8 w-8 flex-none place-items-center rounded-[var(--r-sm)] text-[var(--muted)] transition-colors duration-[var(--dur-1)] hover:bg-[var(--surface-sunken)] hover:text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-[var(--focus)] min-[1024px]:grid",
        className,
      )}
    >
      <Icon aria-hidden className="h-[18px] w-[18px]" />
    </button>
  );
}
