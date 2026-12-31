"use client";

import * as React from "react";
import Link from "next/link";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  AlertTriangle,
  ArrowLeftRight,
  Bell,
  BookOpen,
  Box,
  ClipboardCheck,
  Clock,
  FileCheck2,
  FileClock,
  Stamp,
  Landmark,
  MailWarning,
  MessageSquareText,
  Receipt,
  ShieldCheck,
  TrendingDown,
  Truck,
  type LucideIcon,
} from "lucide-react";

import { useSession } from "@/components/session-provider";
import { formatCount } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { useAttentionBell } from "@/lib/query/hooks";
import { cn } from "@/lib/utils";
import { useBellSeen } from "./bell-seen";

/** Each line opens the page that lists what it counts. A code this version does not know is left out. */
export const BELL_LINES: Record<string, { icon: LucideIcon; label: MessageKey; href: string; tone: "danger" | "warning" | "accent" }> = {
  EXPIRED: { icon: AlertTriangle, label: "bell.expired", href: "/reports/expired", tone: "danger" },
  ORDERS_BLOCKED: { icon: AlertTriangle, label: "bell.ordersBlocked", href: "/sales?status=attention", tone: "danger" },
  APPROVALS: { icon: ShieldCheck, label: "bell.approvals", href: "/stock-adjustments?status=PENDING", tone: "warning" },
  INVOICES_OVERDUE: { icon: FileClock, label: "bell.invoicesOverdue", href: "/invoices?status=OVERDUE", tone: "danger" },
  BILLS_OVERDUE: { icon: Receipt, label: "bell.billsOverdue", href: "/supplier-bills?status=OVERDUE", tone: "danger" },
  PAYROLL_FORMS: { icon: Stamp, label: "bell.payrollForms", href: "/payroll/filings", tone: "warning" },
  SENDS_FAILED: { icon: MailWarning, label: "bell.sendsFailed", href: "/integrations", tone: "warning" },
  LEDGER_WAITING: { icon: BookOpen, label: "bell.ledgerWaiting", href: "/journal?tab=waiting", tone: "warning" },
  BANK_OPEN: { icon: Landmark, label: "bell.bankOpen", href: "/bank", tone: "accent" },
  PAYMENT_NOTICES: { icon: FileCheck2, label: "bell.paymentNotices", href: "/payment-notices", tone: "accent" },
  CHAT_ORDERS: { icon: MessageSquareText, label: "bell.chatOrders", href: "/chat-orders", tone: "accent" },
  TO_PICK: { icon: ClipboardCheck, label: "bell.toPick", href: "/picking", tone: "accent" },
  TO_PACK: { icon: Box, label: "bell.toPack", href: "/packing", tone: "accent" },
  TO_SHIP: { icon: Truck, label: "bell.toShip", href: "/shipping", tone: "accent" },
  TRANSFERS: { icon: ArrowLeftRight, label: "bell.transfers", href: "/transfers", tone: "accent" },
  NEAR_EXPIRY: { icon: Clock, label: "bell.nearExpiry", href: "/reports/near-expiry", tone: "warning" },
  LOW_STOCK: { icon: TrendingDown, label: "bell.lowStock", href: "/reports/low-stock", tone: "warning" },
};

const TONE = {
  danger: "text-[var(--danger)]",
  warning: "text-[var(--warning)]",
  accent: "text-[var(--accent)]",
} as const;

const NOTE = "px-2 py-3 text-[13px] text-[var(--muted)]";

/**
 * The bell: what waits for this person now. Not a message inbox: a line shows
 * while there is work behind it and goes away when the work is done. The mark
 * on the bell means something grew since the list was last opened.
 */
export function BellMenu({ className }: { className?: string }) {
  const t = useT();
  const { user } = useSession();
  const query = useAttentionBell();
  const items = React.useMemo(() => query.data?.filter((item) => item.code in BELL_LINES), [query.data]);
  const { fresh, markSeen } = useBellSeen(user.username ?? "", items);
  // which lines were new when the list was opened: opening it clears the mark on the bell, not in the list
  const [freshAtOpen, setFreshAtOpen] = React.useState<string[]>([]);

  const onOpenChange = (open: boolean) => {
    if (!open) return;
    setFreshAtOpen(fresh);
    markSeen();
    void query.refetch();
  };

  return (
    <DropdownMenu.Root modal={false} onOpenChange={onOpenChange}>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={fresh.length > 0 ? t("bell.openNew", { n: fresh.length }) : t("shell.notifications")}
          className={cn("relative data-[state=open]:bg-[var(--surface-sunken)]", className)}
        >
          <Bell aria-hidden className="h-4 w-4" />
          {fresh.length > 0 ? (
            <span
              aria-hidden
              data-testid="bell-mark"
              className="absolute right-[5px] top-[5px] h-[8px] w-[8px] rounded-[var(--r-full)] bg-[var(--danger)] ring-2 ring-[var(--surface)] max-[1023.98px]:right-[11px] max-[1023.98px]:top-[11px]"
            />
          ) : null}
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="wc-menu z-[70] max-h-[min(560px,var(--radix-dropdown-menu-content-available-height))] w-[340px] max-w-[calc(100vw-16px)] overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-strong)] bg-[var(--surface-raised)] p-1 shadow-[var(--shadow-lg)]"
        >
          <DropdownMenu.Label className="px-2 py-[6px] text-[13px] font-semibold text-[var(--foreground)]">{t("bell.title")}</DropdownMenu.Label>
          <DropdownMenu.Separator className="my-1 h-px bg-[var(--border)]" />
          {items === undefined ? (
            <p className={NOTE}>{query.isError ? t("bell.failed") : t("bell.loading")}</p>
          ) : items.length === 0 ? (
            <p className={NOTE}>{t("bell.empty")}</p>
          ) : (
            items.map(({ code, count }) => {
              const { icon: Icon, label, href, tone } = BELL_LINES[code];
              return (
                <DropdownMenu.Item
                  key={code}
                  asChild
                  className="flex min-h-9 cursor-pointer select-none items-center gap-2 rounded-[var(--r-sm)] px-2 text-[13px] text-[var(--foreground)] outline-none data-[highlighted]:bg-[var(--surface-sunken)] max-[1023.98px]:min-h-11"
                >
                  <Link href={href}>
                    <Icon aria-hidden className={cn("h-4 w-4 flex-none", TONE[tone])} />
                    <span className="min-w-0 flex-1">
                      {t(label)}
                      {freshAtOpen.includes(code) ? (
                        <span className="ml-2 rounded-[var(--r-full)] bg-[var(--accent-subtle)] px-[7px] py-[1px] text-[11px] font-semibold text-[var(--accent)]">
                          {t("bell.new")}
                        </span>
                      ) : null}
                    </span>
                    <span className="qty flex-none font-semibold">{formatCount(count)}</span>
                  </Link>
                </DropdownMenu.Item>
              );
            })
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
