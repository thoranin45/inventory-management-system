"use client";

import * as React from "react";
import { Pencil, Plus } from "lucide-react";
import { toast } from "sonner";

import { passwordFieldClass } from "@/components/account/change-password-form";
import { accountName, Field, FormAlert, type FormError } from "@/components/gl/parts";
import { moneyAccounts } from "@/components/gl/money/quick-entry-model";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { StatusBadge } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import type { BankAccount } from "@/lib/api/schemas/bank";
import { useI18n } from "@/lib/i18n/client";
import { useSaveBankAccount } from "@/lib/query/bank";
import { useGlAccounts } from "@/lib/query/gl";
import { cn } from "@/lib/utils";
import { bankError } from "./bank-copy";

function AccountForm({ account, onDone, onCancel }: { account: BankAccount | null; onDone: () => void; onCancel: () => void }) {
  const { t, locale } = useI18n();
  const chart = useGlAccounts();
  const save = useSaveBankAccount();
  const [name, setName] = React.useState(account?.name ?? "");
  const [tail, setTail] = React.useState(account?.number_tail ?? "");
  const [ledgerId, setLedgerId] = React.useState(account?.gl_account_id ? String(account.gl_account_id) : "");
  const [active, setActive] = React.useState(account?.is_active ?? true);
  const [checked, setChecked] = React.useState(false);
  const [formError, setFormError] = React.useState<FormError | null>(null);

  const nameError = checked && !name.trim() ? t("bank.errName") : "";
  const tailError = checked && tail && !/^\d{3,4}$/.test(tail) ? t("bank.errTail") : "";
  const ledgers = moneyAccounts(chart.data ?? []);
  // An account that was turned off since stays shown, or saving would clear it without a word.
  const kept = account?.gl_account_id && !ledgers.some((a) => a.id === account.gl_account_id)
    ? [{ value: String(account.gl_account_id), label: `${account.gl_account_code} ${account.gl_account_name_th}` }]
    : [];

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setChecked(true);
    setFormError(null);
    if (!name.trim() || (tail && !/^\d{3,4}$/.test(tail))) return;
    const values = { name: name.trim(), number_tail: tail || null, gl_account_id: ledgerId ? Number(ledgerId) : null, is_active: active };
    save.mutateAsync({ id: account?.id ?? null, values }).then(
      (saved) => {
        toast.success(t("bank.accountSaved", { name: saved.name }));
        onDone();
      },
      (error) => setFormError(bankError(t, error)),
    );
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <Field id="bank-name" label={t("bank.accountName")} error={nameError}>
        <input
          id="bank-name"
          autoComplete="off"
          maxLength={100}
          placeholder={t("bank.accountNameExample")}
          aria-invalid={!!nameError}
          aria-describedby={nameError ? "bank-name-note" : undefined}
          className={cn(passwordFieldClass, nameError && "border-[var(--danger)]")}
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
      </Field>
      <Field id="bank-tail" label={t("bank.accountTail")} hint={t("bank.accountTailHint")} error={tailError}>
        <input
          id="bank-tail"
          inputMode="numeric"
          autoComplete="off"
          maxLength={4}
          aria-invalid={!!tailError}
          aria-describedby="bank-tail-note"
          className={cn(passwordFieldClass, "tnum max-w-[140px]", tailError && "border-[var(--danger)]")}
          value={tail}
          onChange={(e) => setTail(e.currentTarget.value.trim())}
        />
      </Field>
      {ledgers.length > 0 || kept.length > 0 ? (
        <Field id="bank-ledger" label={t("bank.accountLedger")} hint={t("bank.accountLedgerHint")}>
          <Select
            id="bank-ledger"
            value={ledgerId}
            onChange={setLedgerId}
            describedBy="bank-ledger-note"
            options={[
              { value: "", label: t("bank.accountLedgerNone") },
              ...kept,
              ...ledgers.map((a) => ({ value: String(a.id), code: a.code, label: accountName(a, locale) })),
            ]}
          />
        </Field>
      ) : null}
      {account ? <Switch checked={active} onCheckedChange={setActive} label={t("bank.accountOn")} description={t("bank.accountOnHint")} /> : null}
      <FormAlert error={formError} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t("gl.cancel")}
        </Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending ? t("gl.saving") : t("gl.save")}
        </Button>
      </div>
    </form>
  );
}

function Accounts({ accounts, onClose }: { accounts: BankAccount[]; onClose: () => void }) {
  const { t } = useI18n();
  // With no account yet there is only one thing to do here.
  const [editing, setEditing] = React.useState<BankAccount | "new" | null>(accounts.length === 0 ? "new" : null);
  if (editing) {
    const first = accounts.length === 0;
    return (
      <DialogContent title={t(editing === "new" ? "bank.addAccount" : "bank.editAccount")}>
        <AccountForm account={editing === "new" ? null : editing} onDone={first ? onClose : () => setEditing(null)} onCancel={first ? onClose : () => setEditing(null)} />
      </DialogContent>
    );
  }
  return (
    <DialogContent title={t("bank.accounts")} description={t("bank.accountsLede")}>
      <ul className="flex flex-col gap-2">
        {accounts.map((account) => (
          <li key={account.id} className="flex items-center gap-3 rounded-[var(--r-md)] border border-[var(--border)] px-3 py-2 text-[13px]">
            <span className="min-w-0 flex-1">
              <span className="font-medium [overflow-wrap:anywhere]">{account.name}</span>
              {account.number_tail ? <span className="mono ml-2 text-[var(--muted)]">…{account.number_tail}</span> : null}
              <span className="block text-[12px] text-[var(--muted)]">
                {account.gl_account_code ? t("bank.postsTo", { code: account.gl_account_code }) : t("bank.postsToNone")}
              </span>
            </span>
            {account.is_active ? null : <StatusBadge tone="neutral" label={t("bank.off")} />}
            <Button size="icon" variant="ghost" aria-label={t("money.editOf", { name: account.name })} onClick={() => setEditing(account)}>
              <Pencil aria-hidden className="h-4 w-4" />
            </Button>
          </li>
        ))}
      </ul>
      <div>
        <Button onClick={() => setEditing("new")}>
          <Plus aria-hidden className="h-4 w-4" />
          {t("bank.addAccount")}
        </Button>
      </div>
    </DialogContent>
  );
}

/** Our own bank accounts: a name to tell them apart, and where their money is in the chart of accounts. */
export function BankAccountsDialog({ open, accounts, onClose }: { open: boolean; accounts: BankAccount[]; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      {open ? <Accounts accounts={accounts} onClose={onClose} /> : null}
    </Dialog>
  );
}
