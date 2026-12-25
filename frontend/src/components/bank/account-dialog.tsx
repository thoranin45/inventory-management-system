"use client";

import * as React from "react";
import { toast } from "sonner";

import { passwordFieldClass } from "@/components/account/change-password-form";
import { accountName, Field, FormAlert, type FormError } from "@/components/gl/parts";
import { moneyAccounts } from "@/components/gl/money/quick-entry-model";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { BankAccount } from "@/lib/api/schemas/bank";
import { useI18n } from "@/lib/i18n/client";
import { useSaveBankAccount } from "@/lib/query/bank";
import { useGlAccounts } from "@/lib/query/gl";
import { cn } from "@/lib/utils";
import { bankError } from "./bank-copy";

function AccountForm({ account, onDone }: { account: BankAccount | null; onDone: () => void }) {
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
        <Button type="button" variant="ghost" onClick={onDone}>
          {t("gl.cancel")}
        </Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending ? t("gl.saving") : t("gl.save")}
        </Button>
      </div>
    </form>
  );
}

/** One of our own bank accounts, new or changed: a name to tell it apart, and where its money is in the chart of accounts. */
export function BankAccountDialog({ open, account, onClose }: { open: boolean; account: BankAccount | null; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent title={t(account ? "bank.editAccount" : "bank.addAccount")}>
        <AccountForm account={account} onDone={onClose} />
      </DialogContent>
    </Dialog>
  );
}
