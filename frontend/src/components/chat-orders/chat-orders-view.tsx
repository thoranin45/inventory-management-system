"use client";

import * as React from "react";
import Link from "next/link";
import { ExternalLink } from "lucide-react";

import { useSession } from "@/components/session-provider";
import { useOpenDocument } from "@/components/document-page/doc-trail";
import { ChannelChip } from "@/components/sales/ship-to-fields";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { FilterStrip } from "@/components/ui/filter-strip";
import { PageHeader } from "@/components/ui/page-header";
import { SearchInput } from "@/components/ui/search-input";
import { EmptyState } from "@/components/ui/states";
import { CHAT_ORDER_STATUSES, chatText, type ChatOrder } from "@/lib/api/schemas/chat-orders";
import { isAdmin } from "@/lib/auth/permissions";
import { formatBusinessDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useListParams } from "@/lib/list-params";
import { useChatOrders } from "@/lib/query/chat-orders";
import { ChatOrderDrawer } from "./chat-order-drawer";
import { LineName } from "./line-name";
import { ChatOrderStatusBadge } from "./status-badge";

const TABS = [...CHAT_ORDER_STATUSES, "all"] as const;

/** Orders customers wrote in a chat, waiting for someone to check them (Admin only). */
export function ChatOrdersView() {
  const { t, locale } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const { state, setSearch, setPage, setFilter } = useListParams({ filter: "NEW", filterKey: "status" });
  const filter = TABS.find((tab) => tab === state.filter) ?? "NEW";
  const { data, isLoading, isFetching, isPlaceholderData, error, refetch } = useChatOrders(
    { page: state.page, page_size: state.pageSize, search: state.search || undefined, status: filter === "all" ? undefined : filter },
    admin,
  );
  const [chatId, setChatId] = React.useState<number | null>(null);
  const [open, setOpen] = React.useState(false);
  const openOrder = useOpenDocument("SALES_ORDER");

  if (!admin) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("chatOrders.title")} />
        <EmptyState title={t("integrations.adminsOnlyTitle")} message={t("chatOrders.adminsOnlyBody")} />
      </div>
    );
  }

  const sender = (row: ChatOrder) => (
    <span className="flex flex-wrap items-center gap-2">
      <span className="font-medium">{row.sender_name ?? t("chatOrders.noName")}</span>
      <ChannelChip channel={row.channel} />
      <LineName chat={row} />
    </span>
  );
  const received = (row: ChatOrder) => <span className="tnum whitespace-nowrap">{formatBusinessDateTime(row.received_at, locale)}</span>;
  const text = (row: ChatOrder) => <span className="line-clamp-2 whitespace-pre-line break-words text-[var(--muted)]">{chatText(row)}</span>;
  const columns: Column<ChatOrder>[] = [
    { key: "received", header: t("chatOrders.colReceived"), cell: received },
    { key: "sender", header: t("chatOrders.colSender"), cell: sender },
    { key: "message", header: t("chatOrders.message"), cell: text },
    { key: "status", header: t("chatOrders.colStatus"), cell: (row) => <ChatOrderStatusBadge status={row.status} /> },
    { key: "order", header: t("chatOrders.salesOrder"), cell: (row) => <span className="mono">{row.so_number ?? "—"}</span>, secondary: true },
  ];

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("chatOrders.title")}
        subtitle={t("chatOrders.subtitle")}
        actions={
          <Button asChild>
            <a href="/shop" target="_blank" rel="noreferrer">
              <ExternalLink aria-hidden className="h-4 w-4" />
              {t("chatOrders.shopPage")}
            </a>
          </Button>
        }
      />
      <div className="flex flex-wrap items-center gap-3">
        <FilterStrip
          ariaLabel={t("chatOrders.filterLabel")}
          options={TABS.map((key) => ({ key, label: t(key === "all" ? "orders.tabAll" : `chatOrders.st_${key}`) }))}
          value={filter}
          onChange={setFilter}
        />
        <SearchInput value={state.search} onCommit={setSearch} placeholder={t("chatOrders.searchPlaceholder")} ariaLabel={t("chatOrders.searchLabel")} className="max-w-[320px]" />
      </div>
      <DataTable<ChatOrder>
        columns={columns}
        rows={data?.items ?? []}
        getRowKey={(row) => String(row.id)}
        onRowActivate={(row) => {
          setChatId(row.id);
          setOpen(true);
        }}
        isLoading={isLoading}
        isFetching={isFetching}
        isSwitching={isPlaceholderData}
        error={error ?? undefined}
        onRetry={() => void refetch()}
        emptyMessage={t("chatOrders.empty")}
        emptyState={
          filter === "NEW" && !state.search ? (
            <EmptyState
              message={t("chatOrders.emptyNew")}
              action={
                <Link href="/integrations" className="text-[13px] text-[var(--accent)] underline-offset-2 hover:underline">
                  {t("chatOrders.connect")}
                </Link>
              }
            />
          ) : undefined
        }
        tabletLayout="table"
        pagination={
          data
            ? {
                page: data.pagination.page,
                pageSize: data.pagination.page_size,
                totalItems: data.pagination.total_items,
                totalPages: data.pagination.total_pages,
                onPageChange: setPage,
              }
            : undefined
        }
        renderCard={(row) => ({
          title: sender(row),
          badge: <ChatOrderStatusBadge status={row.status} />,
          meta: (
            <>
              {received(row)}
              {text(row)}
              {row.so_number ? <span className="mono">{row.so_number}</span> : null}
            </>
          ),
        })}
      />
      <ChatOrderDrawer
        id={chatId}
        open={open}
        onOpenChange={setOpen}
        onOpenOrder={(made) => openOrder(made.sales_order_id)}
      />
    </div>
  );
}
