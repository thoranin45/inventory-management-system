"use client";

import * as React from "react";
import { Landmark, Pencil, Plus } from "lucide-react";

import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import type { BankAccount } from "@/lib/api/schemas/bank";
import { isAdmin } from "@/lib/auth/permissions";
import { useI18n } from "@/lib/i18n/client";
import { useBankAccounts } from "@/lib/query/bank";
import { BankAccountDialog } from "./account-dialog";

function AccountRow({ account, onEdit }: { account: BankAccount; onEdit: () => void }) {
  const { t } = useI18n();
  return (
    <li className="flex items-center gap-3 border-b border-[var(--border)] px-4 py-3 text-[13px] last:border-b-0">
      <span aria-hidden className="grid h-9 w-9 flex-none place-items-center rounded-[var(--r-sm)] bg-[var(--accent-subtle)] text-[var(--accent)]">
        <Landmark className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="font-medium [overflow-wrap:anywhere]">{account.name}</span>
        {account.number_tail ? <span className="mono ml-2 text-[var(--muted)]">…{account.number_tail}</span> : null}
        <span className="block text-[12px] text-[var(--muted)]">
          {account.gl_account_code ? t("bank.postsTo", { code: account.gl_account_code }) : t("bank.postsToNone")}
        </span>
      </span>
      {account.is_active ? null : <StatusBadge tone="neutral" label={t("bank.off")} />}
      <Button size="icon" variant="ghost" aria-label={t("money.editOf", { name: account.name })} onClick={onEdit}>
        <Pencil aria-hidden className="h-4 w-4" />
      </Button>
    </li>
  );
}

/** Our own bank accounts, whose statements are imported on "Bank transactions" (Admin only). */
export function BankAccountsView() {
  const { t } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const { data, error, isLoading, refetch } = useBankAccounts(admin);
  const [open, setOpen] = React.useState(false);
  // Kept while the box closes, so it still has its content.
  const [editing, setEditing] = React.useState<BankAccount | null>(null);
  const show = (account: BankAccount | null) => {
    setEditing(account);
    setOpen(true);
  };
  const add = (
    <Button variant="primary" onClick={() => show(null)}>
      <Plus aria-hidden className="h-4 w-4" />
      {t("bank.addAccount")}
    </Button>
  );
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("nav.bankAccounts")} subtitle={admin ? t("bank.accountsLede") : undefined} actions={data?.length ? add : undefined} />
      {!admin ? (
        <EmptyState title={t("gl.adminsOnlyTitle")} message={t("settings.adminsOnlyBody")} />
      ) : isLoading ? (
        <LoadingState />
      ) : !data ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : data.length === 0 ? (
        <EmptyState title={t("bank.noAccountTitle")} message={t("bank.noAccountBody")} action={add} />
      ) : (
        <ul className="wc-view-in max-w-[760px] overflow-hidden rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)]">
          {data.map((account) => (
            <AccountRow key={account.id} account={account} onEdit={() => show(account)} />
          ))}
        </ul>
      )}
      <BankAccountDialog open={open} account={editing} onClose={() => setOpen(false)} />
    </div>
  );
}
