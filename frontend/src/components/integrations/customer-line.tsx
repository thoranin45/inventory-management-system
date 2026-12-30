"use client";

import * as React from "react";
import { KeyRound, Link2, Unlink } from "lucide-react";
import { toast } from "sonner";

import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import type { LineLinkCode, LineLinkStatus } from "@/lib/api/schemas/integrations";
import { isAdmin } from "@/lib/auth/permissions";
import { formatBusinessDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { useCreateLineLinkCode, useCustomerLine, useRemoveLineLink } from "@/lib/query/integrations";
import type { Tone } from "@/lib/status";
import { CopyValue } from "./line-document";
import { errorOf, FormAlert, type FormError } from "./parts";

const STATUS_VIEW: Record<LineLinkStatus, { tone: Tone; label: MessageKey }> = {
  NONE: { tone: "neutral", label: "integrations.lineStatusNone" },
  LINKED: { tone: "success", label: "integrations.lineStatusLinked" },
  BLOCKED: { tone: "warning", label: "integrations.lineStatusBlocked" },
};

export function LineStatusBadge({ status }: { status: LineLinkStatus }) {
  const { t } = useI18n();
  const view = STATUS_VIEW[status];
  return <StatusBadge tone={view.tone} label={t(view.label)} />;
}

/**
 * I2: the customer's LINE link, inside the customer's edit drawer (admins).
 * A one-time code links the person's LINE account: they add the shop's OA and
 * send the code in the chat. Staff never see the LINE user id.
 */
export function CustomerLinePanel({ customerId, customerName }: { customerId: number; customerName: string }) {
  const { t, locale } = useI18n();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  const state = useCustomerLine(customerId, { enabled: admin });
  const makeCode = useCreateLineLinkCode();
  const unlink = useRemoveLineLink();
  const [code, setCode] = React.useState<LineLinkCode | null>(null);
  const [confirming, setConfirming] = React.useState(false);
  const [error, setError] = React.useState<FormError | null>(null);
  if (!admin) return null;
  const s = state.data;

  const create = async () => {
    setError(null);
    try {
      setCode(await makeCode.mutateAsync(customerId));
    } catch (err) {
      setError(errorOf(t, err));
    }
  };
  const remove = async () => {
    setError(null);
    try {
      await unlink.mutateAsync(customerId);
      setConfirming(false);
      setCode(null);
      toast.success(t("integrations.lineUnlinked"));
    } catch (err) {
      setError(errorOf(t, err));
    }
  };

  return (
    <section
      aria-label={t("integrations.lineSection")}
      className="flex flex-col gap-3 rounded-[var(--r-md)] border border-[var(--border)] p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-[13px] font-semibold">{t("integrations.lineSection")}</h3>
        {s ? <LineStatusBadge status={s.status} /> : null}
        {s?.linked_at && s.status !== "NONE" ? (
          <span className="tnum text-[12px] text-[var(--muted)]">
            {t("integrations.lineLinkedOn", { date: formatBusinessDateTime(s.linked_at, locale) })}
          </span>
        ) : null}
      </div>
      {state.isError ? <FormAlert error={errorOf(t, state.error)} /> : null}
      {s && !s.line.configured ? (
        <p className="text-[12px] text-[var(--muted)]">{t("integrations.lineNotConfiguredNote")}</p>
      ) : null}
      {s?.can_link === false ? <p className="text-[12px] text-[var(--muted)]">{t("integrations.lineNotForWalkIn")}</p> : null}
      {s?.status === "BLOCKED" ? <p className="text-[12px] text-[var(--muted)]">{t("integrations.lineBlockedNote")}</p> : null}

      {code ? (
        <div data-testid="line-code" className="flex flex-col gap-2 rounded-[var(--r-sm)] bg-[var(--surface-sunken)] p-3 text-[12.5px]">
          <span>
            {code.line.oa_basic_id
              ? t("integrations.lineCodeHow", { oa: code.line.oa_basic_id })
              : t("integrations.lineCodeHowNoOa")}
          </span>
          <CopyValue value={code.code} label={t("integrations.lineCopyCode")} />
          <span className="text-[var(--muted)]">
            {t("integrations.lineCodeExpires", { date: formatBusinessDateTime(code.expires_at, locale) })}
          </span>
          {code.line.add_friend_url ? (
            <a className="inline-flex items-center gap-1 underline" href={code.line.add_friend_url} target="_blank" rel="noreferrer">
              <Link2 aria-hidden className="h-4 w-4" />
              {t("integrations.lineAddFriend")}
            </a>
          ) : null}
        </div>
      ) : s?.open_code_expires_at && s.status === "NONE" ? (
        <p className="text-[12px] text-[var(--muted)]">
          {t("integrations.lineCodeOpen", { date: formatBusinessDateTime(s.open_code_expires_at, locale) })}
        </p>
      ) : null}

      <FormAlert error={error} />
      <div className="flex flex-wrap gap-2">
        {s?.can_link === false ? null : (
          <Button type="button" variant="secondary" disabled={makeCode.isPending || !s} onClick={() => void create()}>
            <KeyRound aria-hidden className="h-4 w-4" />
            {s?.status === "NONE" && !code ? t("integrations.lineMakeCode") : t("integrations.lineNewCode")}
          </Button>
        )}
        {s && s.status !== "NONE" ? (
          confirming ? (
            <span className="flex flex-wrap items-center gap-2 text-[12.5px]">
              <span>{t("integrations.lineUnlinkConfirm", { name: customerName })}</span>
              <Button type="button" variant="danger" disabled={unlink.isPending} onClick={() => void remove()}>
                {t("integrations.lineUnlink")}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setConfirming(false)}>
                {t("integrations.cancel")}
              </Button>
            </span>
          ) : (
            <Button type="button" variant="ghost" onClick={() => setConfirming(true)}>
              <Unlink aria-hidden className="h-4 w-4" />
              {t("integrations.lineUnlink")}
            </Button>
          )
        ) : null}
      </div>
    </section>
  );
}
