"use client";

import * as React from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Ellipsis, Eye, EyeOff, KeyRound, ScanBarcode, ShieldCheck, Shuffle, UserCheck, UserPlus, UserX, Warehouse } from "lucide-react";
import { toast } from "sonner";

import { ChangePasswordDialog } from "@/components/account/change-password-dialog";
import { passwordFieldClass } from "@/components/account/change-password-form";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import { accountMessageText } from "@/lib/account-copy";
import { isApiError } from "@/lib/api/errors";
import {
  createUserFormSchema,
  generateTemporaryPassword,
  resetPasswordFormSchema,
  USER_ROLES,
  type CreateUserForm,
  type UserRole,
  type UserRow,
} from "@/lib/api/schemas/users";
import { isAdmin } from "@/lib/auth/permissions";
import { formatBusinessDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import type { MessageKey, MessageVars } from "@/lib/i18n/translate";
import { useCreateUser, useResetPassword, useUpdateUser, useUsers } from "@/lib/query/users";
import { cn } from "@/lib/utils";

/**
 * Go-live G2: the Admin's Users page. Add accounts with a temporary password,
 * change a role, turn an account off or on, and reset a password. The backend
 * enforces every rule (Admin only, nobody changes their own role or status,
 * one active admin always remains) and writes the audit log; a role, status or
 * password change signs that user out everywhere.
 */

type T = (key: MessageKey, vars?: MessageVars) => string;

type Pending =
  | { kind: "create" }
  | { kind: "role"; user: UserRow; role: UserRole }
  | { kind: "status"; user: UserRow; active: boolean }
  | { kind: "pay"; user: UserRow; allow: boolean }
  | { kind: "reset"; user: UserRow }
  | { kind: "own-password" }
  | null;

const MENU_ITEM =
  "flex min-h-9 cursor-pointer select-none items-center gap-2 rounded-[var(--r-sm)] px-2 text-[13px] text-[var(--foreground)] outline-none data-[highlighted]:bg-[var(--surface-sunken)] max-[1023.98px]:min-h-11";

const textFieldClass = passwordFieldClass;

function roleText(t: T, role: string): string {
  const upper = role.toUpperCase();
  if (upper === "ADMIN") return t("account.roleAdmin");
  if (upper === "WAREHOUSE") return t("account.roleWarehouse");
  if (upper === "CASHIER") return t("account.roleCashier");
  return role;
}

/** What changing somebody to a role is called, in the menu and in the question. */
const MAKE: Record<UserRole, { icon: typeof Warehouse; action: MessageKey; question: MessageKey }> = {
  WAREHOUSE: { icon: Warehouse, action: "users.makeWarehouse", question: "users.confirmMakeWarehouseTitle" },
  CASHIER: { icon: ScanBarcode, action: "users.makeCashier", question: "users.confirmMakeCashierTitle" },
  ADMIN: { icon: ShieldCheck, action: "users.makeAdmin", question: "users.confirmMakeAdminTitle" },
};

interface FormError {
  message: string;
  requestId?: string;
}

function errorOf(t: T, error: unknown): FormError {
  return {
    message: accountMessageText(t, isApiError(error) ? error.userMessage : undefined),
    requestId: isApiError(error) ? error.requestId : undefined,
  };
}

function FormAlert({ error }: { error: FormError | null }) {
  const { t } = useI18n();
  if (!error) return null;
  return (
    <div
      role="alert"
      className="flex flex-col gap-1 rounded-[var(--r-sm)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[var(--danger-subtle)] px-3 py-2 text-[12px] text-[var(--danger)]"
    >
      <span>{error.message}</span>
      {error.requestId ? (
        <span className="text-[11px] text-[var(--muted)]">
          {t("common.requestId")} <span className="mono select-all">{error.requestId}</span>
        </span>
      ) : null}
    </div>
  );
}

function FieldNote({ id, error, hint }: { id: string; error?: string; hint?: string }) {
  const { t } = useI18n();
  if (error) {
    return (
      <span id={`${id}-note`} className="text-[11.5px] text-[var(--danger)]">
        {accountMessageText(t, error)}
      </span>
    );
  }
  return hint ? (
    <span id={`${id}-note`} className="text-[11.5px] text-[var(--faint)]">
      {hint}
    </span>
  ) : null;
}

/** Temporary password input with a Generate button (visible text, so it can be passed on). */
function TemporaryPasswordField({
  id,
  value,
  onChange,
  error,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
}) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-[5px]">
      <label htmlFor={id} className="text-[12px] font-medium">
        {t("users.tempPassword")}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={!!error}
          aria-describedby={`${id}-note`}
          className={cn(textFieldClass, "mono", error && "border-[var(--danger)]")}
          value={value}
          onChange={(e) => onChange(e.currentTarget.value)}
        />
        <Button type="button" className="h-[38px] flex-none max-[1023.98px]:h-11" onClick={() => onChange(generateTemporaryPassword())}>
          <Shuffle aria-hidden className="h-4 w-4" />
          {t("users.generate")}
        </Button>
      </div>
      <FieldNote id={id} error={error} hint={t("users.tempPasswordHint")} />
    </div>
  );
}

function MustChangeCheckbox({ id, checked, onChange }: { id: string; checked: boolean; onChange: (v: boolean) => void }) {
  const { t } = useI18n();
  return (
    <label htmlFor={id} className="flex items-start gap-2 text-[13px]">
      <input id={id} type="checkbox" className="mt-[3px]" checked={checked} onChange={(e) => onChange(e.currentTarget.checked)} />
      <span>{t("users.mustChangeLabel")}</span>
    </label>
  );
}

function fieldErrorsOf(issues: { path: PropertyKey[]; message: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of issues) {
    const key = String(issue.path[0] ?? "");
    if (key && !out[key]) out[key] = issue.message;
  }
  return out;
}

const PASSWORD_FIELD_ERRORS = new Set([
  "Password must not be blank",
  "Password must be at least 10 characters",
  "Password must not exceed 72 UTF-8 bytes",
  "Password must not be the same as the username",
]);

function CreateUserDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const create = useCreateUser();
  const [values, setValues] = React.useState<CreateUserForm>(() => ({
    username: "",
    role: "WAREHOUSE",
    password: generateTemporaryPassword(),
    must_change_password: true,
  }));
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [formError, setFormError] = React.useState<FormError | null>(null);

  const set = <K extends keyof CreateUserForm>(name: K, value: CreateUserForm[K]) => {
    setValues((v) => ({ ...v, [name]: value }));
    setErrors((e) => (e[name] ? { ...e, [name]: "" } : e));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const parsed = createUserFormSchema.safeParse(values);
    if (!parsed.success) {
      setErrors(fieldErrorsOf(parsed.error.issues));
      return;
    }
    try {
      const user = await create.mutateAsync(parsed.data);
      toast.success(t("users.created", { name: user.username }));
      onClose();
    } catch (error) {
      const message = isApiError(error) ? error.userMessage : "";
      if (message === "Username already exists") return setErrors({ username: message });
      if (PASSWORD_FIELD_ERRORS.has(message)) return setErrors({ password: message });
      setFormError(errorOf(t, error));
    }
  };

  return (
    <DialogContent title={t("users.add")} description={t("users.createLede")} className="w-[min(480px,94vw)]">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <div className="flex flex-col gap-[5px]">
          <label htmlFor="new-user-username" className="text-[12px] font-medium">
            {t("users.username")}
          </label>
          <input
            id="new-user-username"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoFocus
            aria-invalid={!!errors.username}
            aria-describedby="new-user-username-note"
            className={cn(textFieldClass, errors.username && "border-[var(--danger)]")}
            value={values.username}
            onChange={(e) => set("username", e.currentTarget.value)}
          />
          <FieldNote id="new-user-username" error={errors.username} hint={t("users.usernameHint")} />
        </div>

        <fieldset className="flex flex-col gap-[6px]">
          <legend className="mb-[5px] text-[12px] font-medium">{t("users.role")}</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {(["WAREHOUSE", "CASHIER", "ADMIN"] as const).map((role) => (
              <label key={role} className="flex min-h-9 items-center gap-2 text-[13px]">
                <input
                  type="radio"
                  name="new-user-role"
                  value={role}
                  checked={values.role === role}
                  onChange={() => set("role", role)}
                />
                {roleText(t, role)}
              </label>
            ))}
          </div>
          {values.role === "CASHIER" ? <p className="wc-view-in text-[12px] text-[var(--muted)]">{t("users.cashierHint")}</p> : null}
        </fieldset>

        <TemporaryPasswordField
          id="new-user-password"
          value={values.password}
          onChange={(v) => set("password", v)}
          error={errors.password}
        />
        <MustChangeCheckbox
          id="new-user-must-change"
          checked={values.must_change_password}
          onChange={(v) => set("must_change_password", v)}
        />

        <FormAlert error={formError} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("users.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={create.isPending}>
            <UserPlus aria-hidden className="h-4 w-4" />
            {create.isPending ? t("users.creating") : t("users.add")}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}

function ResetPasswordDialog({ user, onClose }: { user: UserRow; onClose: () => void }) {
  const { t } = useI18n();
  const reset = useResetPassword();
  const [password, setPassword] = React.useState(() => generateTemporaryPassword());
  const [mustChange, setMustChange] = React.useState(true);
  const [error, setError] = React.useState<string | undefined>();
  const [formError, setFormError] = React.useState<FormError | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const parsed = resetPasswordFormSchema.safeParse({ new_password: password, must_change_password: mustChange });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message);
      return;
    }
    try {
      await reset.mutateAsync({ id: user.id, ...parsed.data });
      toast.success(t("users.resetDone", { name: user.username }));
      onClose();
    } catch (err) {
      const message = isApiError(err) ? err.userMessage : "";
      if (PASSWORD_FIELD_ERRORS.has(message)) return setError(message);
      setFormError(errorOf(t, err));
    }
  };

  return (
    <DialogContent
      title={t("users.resetTitle", { name: user.username })}
      description={t("users.resetLede", { name: user.username })}
      className="w-[min(480px,94vw)]"
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <TemporaryPasswordField
          id="reset-password"
          value={password}
          onChange={(v) => {
            setPassword(v);
            setError(undefined);
          }}
          error={error}
        />
        <MustChangeCheckbox id="reset-must-change" checked={mustChange} onChange={setMustChange} />
        <FormAlert error={formError} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("users.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={reset.isPending}>
            <KeyRound aria-hidden className="h-4 w-4" />
            {reset.isPending ? t("users.saving") : t("users.resetPassword")}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}

/** Confirm a role or status change (both sign the user out), or who may see pay. */
function ConfirmChangeDialog({ pending, onClose }: { pending: Extract<Pending, { kind: "role" | "status" | "pay" }>; onClose: () => void }) {
  const { t } = useI18n();
  const update = useUpdateUser();
  const [formError, setFormError] = React.useState<FormError | null>(null);
  const name = pending.user.username;

  let title: string;
  let body: string;
  if (pending.kind === "role") {
    title = t(MAKE[pending.role].question, { name });
    body = t("users.confirmRoleBody", { name }) + (pending.role === "CASHIER" ? ` ${t("users.cashierHint")}` : "");
  } else if (pending.kind === "pay") {
    title = t(pending.allow ? "users.confirmAllowPayTitle" : "users.confirmDenyPayTitle", { name });
    body = t(pending.allow ? "users.confirmAllowPayBody" : "users.confirmDenyPayBody", { name });
  } else if (pending.active) {
    title = t("users.confirmActivateTitle", { name });
    body = t("users.confirmActivateBody", { name });
  } else {
    title = t("users.confirmDeactivateTitle", { name });
    body = t("users.confirmDeactivateBody", { name });
  }

  const confirm = async () => {
    setFormError(null);
    try {
      await update.mutateAsync({
        id: pending.user.id,
        changes:
          pending.kind === "role" ? { role: pending.role } : pending.kind === "pay" ? { can_see_pay: pending.allow } : { is_active: pending.active },
      });
      toast.success(t("users.updated", { name }));
      onClose();
    } catch (error) {
      setFormError(errorOf(t, error));
    }
  };

  const danger = pending.kind === "status" && !pending.active;
  return (
    <DialogContent title={title} description={body}>
      <FormAlert error={formError} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>
          {t("users.cancel")}
        </Button>
        <Button type="button" variant={danger ? "danger" : "primary"} disabled={update.isPending} onClick={() => void confirm()}>
          {update.isPending ? t("users.saving") : t("users.confirm")}
        </Button>
      </div>
    </DialogContent>
  );
}

function RowActions({ user, self, seesPay, onPick }: { user: UserRow; self: boolean; seesPay: boolean; onPick: (p: Pending) => void }) {
  const { t } = useI18n();
  if (self) {
    return (
      <Button size="sm" variant="ghost" onClick={() => onPick({ kind: "own-password" })} title={t("users.selfHint")}>
        <KeyRound aria-hidden className="h-4 w-4" />
        {t("account.changePassword")}
      </Button>
    );
  }
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button size="icon" variant="ghost" aria-label={t("users.actionsFor", { name: user.username })} className="max-[1023.98px]:h-11 max-[1023.98px]:w-11">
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
          {USER_ROLES.filter((role) => role !== user.role.toUpperCase()).map((role) => {
            const { icon: Icon, action } = MAKE[role];
            return (
              <DropdownMenu.Item key={role} className={MENU_ITEM} onSelect={() => onPick({ kind: "role", user, role })}>
                <Icon aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
                {t(action)}
              </DropdownMenu.Item>
            );
          })}
          <DropdownMenu.Item className={MENU_ITEM} onSelect={() => onPick({ kind: "status", user, active: !user.is_active })}>
            {user.is_active ? (
              <UserX aria-hidden className="h-4 w-4 flex-none text-[var(--danger)]" />
            ) : (
              <UserCheck aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
            )}
            {user.is_active ? t("users.deactivate") : t("users.activate")}
          </DropdownMenu.Item>
          {seesPay && user.role.toUpperCase() === "ADMIN" ? (
            <DropdownMenu.Item className={MENU_ITEM} onSelect={() => onPick({ kind: "pay", user, allow: !user.can_see_pay })}>
              {user.can_see_pay ? (
                <EyeOff aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
              ) : (
                <Eye aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
              )}
              {t(user.can_see_pay ? "users.denyPay" : "users.allowPay")}
            </DropdownMenu.Item>
          ) : null}
          <DropdownMenu.Item className={MENU_ITEM} onSelect={() => onPick({ kind: "reset", user })}>
            <KeyRound aria-hidden className="h-4 w-4 flex-none text-[var(--muted)]" />
            {t("users.resetPassword")}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function UsersView() {
  const { t, locale } = useI18n();
  const { user: me } = useSession();
  const admin = isAdmin(me.role);
  const { data, isLoading, error, refetch } = useUsers({ enabled: admin });
  const [pending, setPending] = React.useState<Pending>(null);
  const close = React.useCallback(() => setPending(null), []);

  if (!admin) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t("users.title")} />
        <EmptyState title={t("users.adminsOnlyTitle")} message={t("users.adminsOnlyBody")} />
      </div>
    );
  }

  const nameCell = (u: UserRow) => (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="mono font-semibold">{u.username}</span>
      {u.id === me.id ? <StatusBadge tone="accent" label={t("users.you")} /> : null}
    </span>
  );
  const roleCell = (u: UserRow) => (
    <span className="inline-flex flex-wrap items-center gap-2">
      {roleText(t, u.role)}
      {u.can_see_pay ? <StatusBadge tone="info" label={t("users.seesPay")} /> : null}
    </span>
  );
  const statusCell = (u: UserRow) => (
    <StatusBadge tone={u.is_active ? "success" : "neutral"} label={u.is_active ? t("users.active") : t("users.inactive")} />
  );
  const passwordCell = (u: UserRow) =>
    u.must_change_password ? (
      <StatusBadge tone="warning" label={t("users.mustChange")} />
    ) : u.password_changed_at ? (
      <span className="tnum">{t("users.changedOn", { date: formatBusinessDateTime(u.password_changed_at, locale) })}</span>
    ) : (
      <span className="text-[var(--faint)]">{t("users.notSetInApp")}</span>
    );
  const actionsCell = (u: UserRow) => <RowActions user={u} self={u.id === me.id} seesPay={me.can_see_pay} onPick={setPending} />;

  const columns: Column<UserRow>[] = [
    { key: "user", header: t("users.colUser"), cell: nameCell, sortVal: (u) => u.username.toLowerCase() },
    { key: "role", header: t("users.colRole"), cell: (u) => roleCell(u), sortVal: (u) => u.role.toUpperCase() },
    { key: "status", header: t("users.colStatus"), cell: statusCell },
    { key: "password", header: t("users.colPassword"), cell: passwordCell, secondary: true },
    { key: "actions", header: t("users.colActions"), cell: actionsCell, align: "right" },
  ];

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("users.title")}
        subtitle={t("users.subtitle")}
        actions={
          <Button variant="primary" onClick={() => setPending({ kind: "create" })}>
            <UserPlus aria-hidden className="h-4 w-4" />
            {t("users.add")}
          </Button>
        }
      />

      <DataTable
        columns={columns}
        rows={data ?? []}
        getRowKey={(u) => String(u.id)}
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        emptyMessage={t("users.empty")}
        tabletLayout="table"
        renderCard={(u) => ({
          title: nameCell(u),
          badge: statusCell(u),
          meta: (
            <>
              {roleCell(u)}
              {passwordCell(u)}
              <span className="ml-auto">{actionsCell(u)}</span>
            </>
          ),
        })}
      />

      <Dialog open={pending !== null && pending.kind !== "own-password"} onOpenChange={(open) => (open ? null : close())}>
        {pending?.kind === "create" ? <CreateUserDialog onClose={close} /> : null}
        {pending?.kind === "reset" ? <ResetPasswordDialog user={pending.user} onClose={close} /> : null}
        {pending?.kind === "role" || pending?.kind === "status" || pending?.kind === "pay" ? <ConfirmChangeDialog pending={pending} onClose={close} /> : null}
      </Dialog>
      <ChangePasswordDialog open={pending?.kind === "own-password"} onOpenChange={(open) => (open ? null : close())} />
    </div>
  );
}
