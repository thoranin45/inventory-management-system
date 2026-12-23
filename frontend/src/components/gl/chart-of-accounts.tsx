"use client";

import * as React from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Ellipsis, FolderTree, ListPlus, Pencil, Plus, Power, PowerOff, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { passwordFieldClass } from "@/components/account/change-password-form";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { FilterStrip } from "@/components/ui/filter-strip";
import { SearchInput } from "@/components/ui/search-input";
import { Select } from "@/components/ui/select";
import { EmptyState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import { ACCOUNT_TYPES, glAccountFormSchema, type AccountType, type GlAccount } from "@/lib/api/schemas/gl";
import { useI18n } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import {
  useCreateGlAccount,
  useDeleteGlAccount,
  useGlAccounts,
  useInstallChartTemplate,
  useUpdateGlAccount,
} from "@/lib/query/gl";
import { cn } from "@/lib/utils";
import { accountName, ConfirmDelete, errorOf, Field, FormAlert, TYPE_LABEL, type FormError } from "./parts";

const MENU_ITEM =
  "flex min-h-9 cursor-pointer select-none items-center gap-2 rounded-[var(--r-sm)] px-2 text-[13px] text-[var(--foreground)] outline-none data-[highlighted]:bg-[var(--surface-sunken)] max-[1023.98px]:min-h-11";

type Pending =
  | { kind: "create"; parent?: GlAccount }
  | { kind: "edit"; account: GlAccount }
  | { kind: "delete"; account: GlAccount }
  | null;

/** The accounts that match, plus the groups above them so the tree still reads. `accounts` is in tree order. */
export function filterChart(accounts: GlAccount[], type: string, search: string): GlAccount[] {
  const q = search.trim().toLowerCase();
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const keep = new Set<number>();
  for (const account of accounts) {
    if (type !== "all" && account.account_type !== type) continue;
    if (q && !`${account.code} ${account.name_th} ${account.name_en ?? ""}`.toLowerCase().includes(q)) continue;
    for (let a: GlAccount | undefined = account; a && !keep.has(a.id); a = a.parent_id === null ? undefined : byId.get(a.parent_id)) {
      keep.add(a.id);
    }
  }
  return accounts.filter((a) => keep.has(a.id));
}

/** `account` and everything inside it: the places it can't be moved to. `accounts` is in tree order. */
export function subtreeIds(accounts: GlAccount[], account: GlAccount): Set<number> {
  const inside = new Set([account.id]);
  for (const a of accounts) if (a.parent_id !== null && inside.has(a.parent_id)) inside.add(a.id);
  return inside;
}

function AccountDialog({
  account,
  parent,
  accounts,
  onClose,
}: {
  account?: GlAccount;
  parent?: GlAccount;
  accounts: GlAccount[];
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const create = useCreateGlAccount();
  const update = useUpdateGlAccount();
  const [values, setValues] = React.useState(() => ({
    code: account?.code ?? "",
    name_th: account?.name_th ?? "",
    name_en: account?.name_en ?? "",
    description: account?.description ?? "",
  }));
  const [type, setType] = React.useState<AccountType>(account?.account_type ?? parent?.account_type ?? "ASSET");
  const [parentId, setParentId] = React.useState<number | null>(account?.parent_id ?? parent?.id ?? null);
  const [isGroup, setIsGroup] = React.useState(account?.is_group ?? false);
  const [isMoney, setIsMoney] = React.useState(account?.is_money ?? false);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [formError, setFormError] = React.useState<FormError | null>(null);
  const busy = create.isPending || update.isPending;

  const blocked = account ? subtreeIds(accounts, account) : new Set<number>();
  const hasInside = blocked.size > 1;
  // The server refuses these changes too; the form says why before the save.
  const typeLocked = !!account && (account.has_entries || hasInside);
  const groupLocked = !!account && (account.has_entries || hasInside);
  const canHoldMoney = type === "ASSET" && !isGroup;
  const groups = accounts.filter(
    (a) => a.is_group && !blocked.has(a.id) && (a.is_active || a.id === account?.parent_id) && (!typeLocked || a.account_type === type),
  );

  const set = (name: keyof typeof values, value: string) => {
    setValues((v) => ({ ...v, [name]: value }));
    setErrors((e) => (e[name] ? { ...e, [name]: "" } : e));
  };
  const pickParent = (value: string) => {
    const next = accounts.find((a) => String(a.id) === value);
    setParentId(next?.id ?? null);
    if (next) setType(next.account_type);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const parsed = glAccountFormSchema.safeParse(values);
    if (!parsed.success) {
      const out: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? "");
        if (key && !out[key]) out[key] = t(issue.message as MessageKey);
      }
      setErrors(out);
      return;
    }
    const input = {
      code: parsed.data.code,
      name_th: parsed.data.name_th,
      name_en: parsed.data.name_en || null,
      description: parsed.data.description || null,
      account_type: type,
      parent_id: parentId,
      is_group: isGroup,
      is_money: isMoney && canHoldMoney,
    };
    try {
      if (account) await update.mutateAsync({ id: account.id, values: { ...input, is_active: account.is_active } });
      else await create.mutateAsync(input);
      toast.success(t("gl.saved", { name: `${input.code} ${input.name_th}` }));
      onClose();
    } catch (error) {
      setFormError(errorOf(t, error));
    }
  };

  const input = (name: "code" | "name_th" | "name_en", extra?: React.InputHTMLAttributes<HTMLInputElement>) => (
    <input
      id={`gl-${name}`}
      autoComplete="off"
      aria-invalid={!!errors[name]}
      aria-describedby={errors[name] || name === "code" ? `gl-${name}-note` : undefined}
      className={cn(passwordFieldClass, errors[name] && "border-[var(--danger)]", name === "code" && "mono")}
      value={values[name]}
      onChange={(e) => set(name, e.currentTarget.value)}
      {...extra}
    />
  );

  return (
    <DialogContent
      title={account ? t("gl.editTitle", { name: `${account.code} ${accountName(account, locale)}` }) : t("gl.add")}
      description={t("gl.formLede")}
      className="w-[min(560px,94vw)]"
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field id="gl-parent" label={t("gl.parent")} hint={t("gl.parentHint")}>
          <Select
            id="gl-parent"
            value={parentId === null ? "" : String(parentId)}
            onChange={pickParent}
            describedBy="gl-parent-note"
            options={[
              { value: "", label: t("gl.noParent") },
              ...groups.map((a) => ({ value: String(a.id), code: a.code, label: accountName(a, locale) })),
            ]}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="gl-code" label={t("gl.code")} hint={t("gl.codeHint")} error={errors.code}>
            {input("code", { autoFocus: true, inputMode: "numeric", maxLength: 20 })}
          </Field>
          <Field
            id="gl-type"
            label={t("gl.type")}
            hint={parentId !== null ? t("gl.typeFromParent") : typeLocked ? t("gl.typeLocked") : undefined}
          >
            <Select
              id="gl-type"
              value={type}
              onChange={(value) => setType(value as AccountType)}
              disabled={parentId !== null || typeLocked}
              options={ACCOUNT_TYPES.map((value) => ({ value, label: t(TYPE_LABEL[value]) }))}
            />
          </Field>
        </div>
        <Field id="gl-name_th" label={t("gl.nameTh")} error={errors.name_th}>
          {input("name_th", { maxLength: 200 })}
        </Field>
        <Field id="gl-name_en" label={t("gl.nameEn")} error={errors.name_en}>
          {input("name_en", { maxLength: 200 })}
        </Field>
        <Field id="gl-description" label={t("gl.description")} error={errors.description}>
          <textarea
            id="gl-description"
            rows={2}
            maxLength={1000}
            className={cn(passwordFieldClass, "h-auto min-h-[60px] py-2 max-[1023.98px]:h-auto")}
            value={values.description}
            onChange={(e) => set("description", e.currentTarget.value)}
          />
        </Field>
        <Switch
          checked={isGroup}
          onCheckedChange={setIsGroup}
          disabled={groupLocked}
          label={t("gl.isGroup")}
          description={groupLocked ? t("gl.isGroupLocked") : t("gl.isGroupHint")}
        />
        {canHoldMoney ? (
          <Switch checked={isMoney} onCheckedChange={setIsMoney} label={t("money.isMoney")} description={t("money.isMoneyHint")} />
        ) : null}
        <FormAlert error={formError} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("gl.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? t("gl.saving") : t("gl.save")}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}

function RowActions({ account, onPick }: { account: GlAccount; onPick: (p: Pending) => void }) {
  const { t, locale } = useI18n();
  const update = useUpdateGlAccount();
  const name = `${account.code} ${accountName(account, locale)}`;
  const toggle = () => {
    const { code, name_th, name_en, account_type, parent_id, is_group, is_money, description } = account;
    update
      .mutateAsync({
        id: account.id,
        values: { code, name_th, name_en, account_type, parent_id, is_group, is_money, description, is_active: !account.is_active },
      })
      .then(
        () => toast.success(t(account.is_active ? "gl.turnedOff" : "gl.turnedOn", { name })),
        (e) => toast.error(errorOf(t, e).message),
      );
  };
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button size="icon" variant="ghost" aria-label={t("gl.actionsFor", { name })} className="max-[1023.98px]:h-11 max-[1023.98px]:w-11">
          <Ellipsis aria-hidden className="h-4 w-4" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className="wc-menu z-[70] min-w-[220px] rounded-[var(--r-md)] border border-[var(--border-strong)] bg-[var(--surface-raised)] p-1 shadow-[var(--shadow-lg)]"
        >
          {account.is_group && account.is_active ? (
            <DropdownMenu.Item className={MENU_ITEM} onSelect={() => onPick({ kind: "create", parent: account })}>
              <ListPlus aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
              {t("gl.addInside")}
            </DropdownMenu.Item>
          ) : null}
          <DropdownMenu.Item className={MENU_ITEM} onSelect={() => onPick({ kind: "edit", account })}>
            <Pencil aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
            {t("gl.edit")}
          </DropdownMenu.Item>
          <DropdownMenu.Item className={MENU_ITEM} onSelect={toggle}>
            {account.is_active ? (
              <PowerOff aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
            ) : (
              <Power aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
            )}
            {account.is_active ? t("gl.turnOff") : t("gl.turnOn")}
          </DropdownMenu.Item>
          {account.has_entries ? null : (
            <DropdownMenu.Item className={MENU_ITEM} onSelect={() => onPick({ kind: "delete", account })}>
              <Trash2 aria-hidden className="h-4 w-4 flex-none text-[var(--danger)]" />
              {t("gl.delete")}
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function ChartOfAccounts() {
  const { t, locale } = useI18n();
  const { data, isLoading, error, refetch } = useGlAccounts();
  const install = useInstallChartTemplate();
  const remove = useDeleteGlAccount();
  const [pending, setPending] = React.useState<Pending>(null);
  const [type, setType] = React.useState("all");
  const [search, setSearch] = React.useState("");
  const [installError, setInstallError] = React.useState<FormError | null>(null);
  const close = () => setPending(null);

  const accounts = React.useMemo(() => data ?? [], [data]);
  const rows = React.useMemo(() => filterChart(accounts, type, search), [accounts, type, search]);

  const startFromTemplate = () => {
    setInstallError(null);
    install.mutateAsync().then(
      (chart) => toast.success(t("gl.templateDone", { n: chart.length })),
      (e) => setInstallError(errorOf(t, e)),
    );
  };

  const nameCell = (a: GlAccount) => (
    <span className="flex min-w-0 items-baseline gap-3" style={{ paddingLeft: a.level * 20 }}>
      <span className={cn("mono flex-none text-[12.5px]", a.is_group ? "font-semibold" : "text-[var(--muted)]")}>{a.code}</span>{" "}
      <span className={cn("min-w-0 truncate", a.is_group && "font-semibold", !a.is_active && "text-[var(--faint)]")} title={a.description ?? undefined}>
        {accountName(a, locale)}
      </span>
    </span>
  );
  const kindCell = (a: GlAccount) => (
    <span className="text-[12.5px] text-[var(--muted)]">{t(a.is_group ? "gl.kindGroup" : a.is_money ? "money.kindMoney" : "gl.kindAccount")}</span>
  );
  const stateCell = (a: GlAccount) => (
    <StatusBadge tone={a.is_active ? "success" : "neutral"} label={a.is_active ? t("gl.on") : t("gl.off")} />
  );
  const actionsCell = (a: GlAccount) => <RowActions account={a} onPick={setPending} />;
  const columns: Column<GlAccount>[] = [
    { key: "account", header: t("gl.colAccount"), cell: nameCell },
    { key: "type", header: t("gl.type"), cell: (a) => t(TYPE_LABEL[a.account_type]) },
    { key: "kind", header: t("gl.colKind"), cell: kindCell, secondary: true },
    { key: "state", header: t("gl.colState"), cell: stateCell },
    { key: "actions", header: t("gl.colActions"), cell: actionsCell, align: "right" },
  ];

  const empty = !!data && data.length === 0;
  return (
    <>
      {empty ? (
        <div className="flex flex-col gap-3">
          <EmptyState
            title={t("gl.emptyTitle")}
            message={t("gl.emptyBody")}
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Button variant="primary" disabled={install.isPending} onClick={startFromTemplate}>
                  <FolderTree aria-hidden className="h-4 w-4" />
                  {install.isPending ? t("gl.saving") : t("gl.useTemplate")}
                </Button>
                <Button onClick={() => setPending({ kind: "create" })}>
                  <Plus aria-hidden className="h-4 w-4" />
                  {t("gl.addByHand")}
                </Button>
              </div>
            }
          />
          <FormAlert error={installError} />
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="rounded-[var(--r-md)] border border-[color-mix(in_srgb,var(--warning)_35%,transparent)] bg-[var(--warning-subtle)] px-4 py-3 text-[12.5px]">
            {t("gl.reviewNotice")}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <FilterStrip
              ariaLabel={t("gl.typeFilter")}
              value={type}
              onChange={setType}
              options={[
                { key: "all", label: t("gl.all") },
                ...ACCOUNT_TYPES.map((key) => ({ key, label: t(TYPE_LABEL[key]) })),
              ]}
            />
            <SearchInput value={search} onCommit={setSearch} placeholder={t("gl.search")} ariaLabel={t("gl.search")} className="max-w-[320px]" />
            <Button variant="primary" className="ml-auto" onClick={() => setPending({ kind: "create" })}>
              <Plus aria-hidden className="h-4 w-4" />
              {t("gl.add")}
            </Button>
          </div>
          <DataTable
            columns={columns}
            rows={rows}
            getRowKey={(a) => String(a.id)}
            isLoading={isLoading}
            error={error}
            onRetry={() => void refetch()}
            emptyMessage={t("common.emptyFilter")}
            tabletLayout="table"
            renderCard={(a) => ({
              title: nameCell(a),
              badge: stateCell(a),
              meta: (
                <>
                  <span>{t(TYPE_LABEL[a.account_type])}</span>
                  {kindCell(a)}
                  <span className="ml-auto">{actionsCell(a)}</span>
                </>
              ),
            })}
          />
        </div>
      )}

      <Dialog open={pending !== null} onOpenChange={(open) => (open ? null : close())}>
        {pending?.kind === "create" ? <AccountDialog parent={pending.parent} accounts={accounts} onClose={close} /> : null}
        {pending?.kind === "edit" ? <AccountDialog account={pending.account} accounts={accounts} onClose={close} /> : null}
        {pending?.kind === "delete" ? (
          <ConfirmDelete
            title={t("gl.deleteTitle", { name: `${pending.account.code} ${accountName(pending.account, locale)}` })}
            body={t("gl.deleteBody")}
            run={() => remove.mutateAsync(pending.account.id)}
            onDone={() => {
              toast.success(t("gl.deleted", { name: `${pending.account.code} ${accountName(pending.account, locale)}` }));
              close();
            }}
            onClose={close}
          />
        ) : null}
      </Dialog>
    </>
  );
}
