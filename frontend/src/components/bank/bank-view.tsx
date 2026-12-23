"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { FileUp, Landmark, Settings2, Wand2 } from "lucide-react";
import { toast } from "sonner";

import { QuickEntryForm } from "@/components/gl/money/quick-entry-form";
import { moneyAccounts } from "@/components/gl/money/quick-entry-model";
import { ReceiptFormDrawer } from "@/components/payments/receipt-form";
import { VoucherFormDrawer } from "@/components/payables/voucher-form";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { FilterStrip } from "@/components/ui/filter-strip";
import { PageHeader } from "@/components/ui/page-header";
import { SearchInput } from "@/components/ui/search-input";
import { Select } from "@/components/ui/select";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import { bankMoney, TRANSACTION_TABS, type BankAccount, type BankTransaction, type Suggestion } from "@/lib/api/schemas/bank";
import { isAdmin } from "@/lib/auth/permissions";
import { formatDocDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useListParams } from "@/lib/list-params";
import { useAutoMatch, useBankAccounts, useBankTransactions } from "@/lib/query/bank";
import { useGlAccounts, useQuickEntries } from "@/lib/query/gl";
import { BankAccountsDialog } from "./accounts-dialog";
import { bankError, shortClock, suggestionNumber } from "./bank-copy";
import { SignedMoney } from "./parts";
import { TransactionDrawer, type RecordKind } from "./transaction-drawer";

/** What the transaction is for, in one line of the list. */
function Answer({ row }: { row: BankTransaction }) {
  const { t } = useI18n();
  if (row.matched) {
    return (
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="mono font-medium">{row.matched.number}</span>
        {row.matched_automatically ? <span className="text-[12px] text-[var(--muted)]">{t("bank.automatic")}</span> : null}
      </span>
    );
  }
  if (row.status === "IGNORED") return <span className="line-clamp-2 text-[var(--muted)]">{row.ignore_reason}</span>;
  const [first] = row.suggestions;
  if (!first) return <span className="text-[var(--muted)]">{t("bank.noAnswer")}</span>;
  return row.suggestion_count > 1 ? (
    <span>{t("bank.manyAnswers", { n: row.suggestion_count })}</span>
  ) : (
    <span className="line-clamp-2">
      <span className="mono">{suggestionNumber(t, first)}</span>
      {first.party_name ? <span className="text-[var(--muted)]"> · {first.party_name}</span> : null}
    </span>
  );
}

function EntryBody({ transaction, account, onDone }: { transaction: BankTransaction; account: BankAccount | undefined; onDone: () => void }) {
  const { t } = useI18n();
  const chart = useGlAccounts();
  const quick = useQuickEntries();
  if (chart.isLoading || quick.isLoading) return <LoadingState />;
  if (!chart.data || !quick.data) {
    return (
      <ErrorState
        error={chart.error ?? quick.error}
        onRetry={() => {
          void chart.refetch();
          void quick.refetch();
        }}
      />
    );
  }
  if (moneyAccounts(chart.data).length === 0 || quick.data.length === 0) {
    return (
      <EmptyState
        title={t("money.notReadyTitle")}
        message={t("bank.entryNotReady")}
        action={
          <Button asChild variant="primary">
            <Link href="/money">{t("money.title")}</Link>
          </Button>
        }
      />
    );
  }
  return (
    <QuickEntryForm
      chart={chart.data}
      entries={quick.data}
      bank={{ money: bankMoney(transaction), direction: transaction.direction, accountId: account?.gl_account_id ?? null }}
      onSaved={onDone}
    />
  );
}

/** Money no document covers, or money moved between our own accounts: the form of "Money in and out". */
function EntryDrawer({ transaction, open, account, onClose }: {
  transaction: BankTransaction | null;
  open: boolean;
  account: BankAccount | undefined;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <Drawer open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DrawerContent title={t(transaction?.direction === "IN" ? "bank.otherIncome" : "bank.otherCost")}>
        {open && transaction ? <EntryBody transaction={transaction} account={account} onDone={onClose} /> : null}
      </DrawerContent>
    </Drawer>
  );
}

type OpenDrawer = "transaction" | "receipt" | "voucher" | "entry" | null;

function Transactions({ accounts, openAccounts }: { accounts: BankAccount[]; openAccounts: () => void }) {
  const { t, locale } = useI18n();
  const sp = useSearchParams();
  const { state, setSearch, setPage, setFilter, cycleSort } = useListParams({ sortOrder: "desc", filter: "OPEN", filterKey: "status" });
  const filter = (TRANSACTION_TABS as readonly string[]).includes(state.filter ?? "") ? state.filter! : "OPEN";
  const [accountId, setAccountId] = React.useState(() => {
    const wanted = sp.get("account");
    return accounts.some((a) => String(a.id) === wanted) ? wanted! : "";
  });
  const [direction, setDirection] = React.useState("");
  const query = {
    page: state.page,
    page_size: state.pageSize,
    search: state.search || undefined,
    status: filter === "all" ? undefined : filter,
    bank_account_id: accountId || undefined,
    direction: direction || undefined,
    sort_by: state.sortBy || undefined,
    sort_order: state.sortBy ? state.sortOrder : undefined,
  };
  const { data, isLoading, isFetching, isPlaceholderData, error, refetch } = useBankTransactions(query, true);
  const autoMatch = useAutoMatch();
  const [open, setOpen] = React.useState<OpenDrawer>(null);
  // Kept while a drawer closes, so it still has content.
  const [current, setCurrent] = React.useState<BankTransaction | null>(null);
  const [suggestion, setSuggestion] = React.useState<Suggestion | null>(null);
  const close = () => setOpen(null);

  const record = (transaction: BankTransaction, kind: RecordKind, chosen: Suggestion | null) => {
    setCurrent(transaction);
    setSuggestion(chosen);
    setOpen(kind === "entry" ? "entry" : transaction.direction === "IN" ? "receipt" : "voucher");
  };
  const money = current ? bankMoney(current) : null;
  const documentIds = suggestion?.documents.map((d) => d.id) ?? [];

  const matchAll = async () => {
    try {
      let matched = 0;
      for (const account of accounts.filter((a) => (accountId ? String(a.id) === accountId : a.is_active))) {
        matched += (await autoMatch.mutateAsync(account.id)).matched;
      }
      if (matched > 0) toast.success(t("bank.autoDone", { n: matched }));
      else toast.info(t("bank.autoNone"));
    } catch (e) {
      toast.error(bankError(t, e).message);
    }
  };

  const badge = (row: BankTransaction) =>
    row.status === "OPEN" ? (
      <StatusBadge tone="warning" label={t("bank.status_OPEN")} />
    ) : row.status === "MATCHED" ? (
      <StatusBadge tone="success" label={t("bank.status_MATCHED")} />
    ) : (
      <StatusBadge tone="neutral" label={t("bank.status_IGNORED")} />
    );
  const manyAccounts = accounts.length > 1 && !accountId;
  const columns: Column<BankTransaction>[] = [
    {
      key: "day",
      header: t("posting.colDate"),
      sortField: "day",
      cell: (row) => (
        <span className="mono whitespace-nowrap text-[var(--muted)]">
          {formatDocDate(row.day, locale)} {shortClock(row.clock)}
        </span>
      ),
    },
    {
      key: "what",
      header: t("bank.colDescription"),
      cell: (row) => (
        <span>
          <span className="line-clamp-2 [overflow-wrap:anywhere]">{row.description || t("bank.noDescription")}</span>
          {manyAccounts ? <span className="block text-[12px] text-[var(--muted)]">{row.bank_account_name}</span> : null}
        </span>
      ),
    },
    { key: "answer", header: t(filter === "OPEN" ? "bank.colMaybe" : "bank.colAnswer"), cell: (row) => <Answer row={row} /> },
    ...(filter === "all" ? [{ key: "status", header: t("sales.colStatus"), cell: badge } satisfies Column<BankTransaction>] : []),
    {
      key: "amount",
      header: t("posting.colAmount"),
      sortField: "amount",
      align: "right",
      cell: (row) => <SignedMoney direction={row.direction} amount={row.amount} />,
    },
  ];

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <FilterStrip
          ariaLabel={t("bank.filterLabel")}
          value={filter}
          onChange={setFilter}
          options={TRANSACTION_TABS.map((key) => ({
            key,
            label: t(key === "all" ? "orders.tabAll" : `bank.status_${key}`),
            count: key === "all" ? undefined : data?.counts[key],
            attention: key === "OPEN",
          }))}
        />
        {accounts.length > 1 ? (
          <Select
            id="bank-account"
            ariaLabel={t("bank.account")}
            className="w-[220px]"
            value={accountId}
            onChange={(value) => {
              setAccountId(value);
              setPage(1);
            }}
            options={[{ value: "", label: t("bank.allAccounts") }, ...accounts.map((a) => ({ value: String(a.id), label: a.name }))]}
          />
        ) : null}
        <Select
          id="bank-direction"
          ariaLabel={t("bank.direction")}
          className="w-[150px]"
          value={direction}
          onChange={(value) => {
            setDirection(value);
            setPage(1);
          }}
          options={[
            { value: "", label: t("bank.bothWays") },
            { value: "IN", label: t("bank.moneyIn") },
            { value: "OUT", label: t("bank.moneyOut") },
          ]}
        />
        <SearchInput
          value={state.search}
          onCommit={setSearch}
          placeholder={t("bank.searchPlaceholder")}
          ariaLabel={t("bank.searchLabel")}
          className="max-w-[280px]"
        />
        <span className="ml-auto flex flex-wrap gap-2">
          <Button disabled={autoMatch.isPending} onClick={() => void matchAll()}>
            <Wand2 aria-hidden className="h-4 w-4" />
            {t(autoMatch.isPending ? "bank.autoRunning" : "bank.auto")}
          </Button>
          <Button onClick={openAccounts}>
            <Settings2 aria-hidden className="h-4 w-4" />
            {t("bank.accounts")}
          </Button>
        </span>
      </div>
      <DataTable<BankTransaction>
        columns={columns}
        rows={data?.items ?? []}
        getRowKey={(row) => String(row.id)}
        onRowActivate={(row) => {
          setCurrent(row);
          setOpen("transaction");
        }}
        isLoading={isLoading}
        isFetching={isFetching}
        isSwitching={isPlaceholderData}
        error={error ?? undefined}
        onRetry={() => void refetch()}
        emptyMessage={t(filter === "OPEN" && !state.search ? "bank.emptyOpen" : "bank.empty")}
        sort={state.sortBy ? { field: state.sortBy, order: state.sortOrder } : null}
        onSort={cycleSort}
        fitColumns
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
          title: row.description || t("bank.noDescription"),
          badge: filter === "all" ? badge(row) : undefined,
          meta: (
            <>
              <span>
                {formatDocDate(row.day, locale)} {shortClock(row.clock)}
              </span>
              <span className="ml-auto">
                <SignedMoney direction={row.direction} amount={row.amount} className="font-semibold" />
              </span>
              <span className="w-full">
                <Answer row={row} />
              </span>
            </>
          ),
        })}
      />
      <TransactionDrawer id={current?.id ?? null} open={open === "transaction"} onClose={close} onRecord={record} />
      <ReceiptFormDrawer
        open={open === "receipt"}
        onOpenChange={close}
        preset={suggestion?.party_id ? { customerId: suggestion.party_id, customerName: suggestion.party_name, invoiceId: null } : null}
        bank={money ? { money, invoiceIds: documentIds } : null}
        onSaved={close}
      />
      <VoucherFormDrawer
        open={open === "voucher"}
        onOpenChange={close}
        preset={suggestion?.party_id ? { supplierId: suggestion.party_id, supplierName: suggestion.party_name, billId: null } : null}
        bank={money ? { money, billIds: documentIds } : null}
        onSaved={close}
      />
      <EntryDrawer transaction={current} open={open === "entry"} account={accounts.find((a) => a.id === current?.bank_account_id)} onClose={close} />
    </>
  );
}

/** I6: every movement on the bank statements, and the document it belongs to (Admin only). */
export function BankView() {
  const { t } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const { data: accounts, error, isLoading, refetch } = useBankAccounts(admin);
  const [settings, setSettings] = React.useState(false);
  const used = accounts?.some((a) => a.transaction_count > 0) ?? false;
  const importLink = (
    <Button asChild variant="primary">
      <Link href="/bank/import">
        <FileUp aria-hidden className="h-4 w-4" />
        {t("bank.import")}
      </Link>
    </Button>
  );
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("bank.title")} subtitle={admin ? t("bank.subtitle") : undefined} actions={used ? importLink : undefined} />
      {!admin ? (
        <EmptyState title={t("gl.adminsOnlyTitle")} message={t("bank.adminsOnlyBody")} />
      ) : isLoading ? (
        <LoadingState />
      ) : !accounts ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : accounts.length === 0 ? (
        <EmptyState
          title={t("bank.noAccountTitle")}
          message={t("bank.noAccountBody")}
          action={
            <Button variant="primary" onClick={() => setSettings(true)}>
              <Landmark aria-hidden className="h-4 w-4" />
              {t("bank.addAccount")}
            </Button>
          }
        />
      ) : used ? (
        <Transactions accounts={accounts} openAccounts={() => setSettings(true)} />
      ) : (
        <EmptyState
          title={t("bank.noFileTitle")}
          message={t("bank.noFileBody")}
          action={
            <span className="flex flex-wrap justify-center gap-2">
              {importLink}
              <Button onClick={() => setSettings(true)}>
                <Settings2 aria-hidden className="h-4 w-4" />
                {t("bank.accounts")}
              </Button>
            </span>
          }
        />
      )}
      {accounts ? <BankAccountsDialog open={settings} accounts={accounts} onClose={() => setSettings(false)} /> : null}
    </div>
  );
}
