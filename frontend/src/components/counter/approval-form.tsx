"use client";

import * as React from "react";
import { ShieldCheck } from "lucide-react";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { isApiError } from "@/lib/api/errors";
import type { CounterApproval } from "@/lib/api/schemas/counter-sales";
import { useT } from "@/lib/i18n/client";
import { useApprove, type ApprovalAsk } from "@/lib/query/counter-sales";
import { cn } from "@/lib/utils";
import { ALERT, baht, DIALOG, FIELD, GO_PRESS, PRESS, refusal } from "./parts";

/** An admin says yes on the cashier's screen. The password goes to the server and nowhere else. */
export function ApprovalForm({ ask, onApproved, onBack }: { ask: ApprovalAsk; onApproved: (approval: CounterApproval) => void; onBack: () => void }) {
  const t = useT();
  const approve = useApprove();
  const [username, setUsername] = React.useState("");
  const [password, setPassword] = React.useState("");
  const problem = !approve.isError ? "" : isApiError(approve.error) && approve.error.status === 429 ? t("counter.approveTries") : refusal(t, approve.error).join(" ");
  return (
    <form
      className="wc-view-in flex flex-col gap-4"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        if (approve.isPending) return;
        approve.mutate({ ...ask, username: username.trim(), password }, { onSuccess: onApproved, onError: () => setPassword("") });
      }}
    >
      <div className="flex gap-3">
        <span aria-hidden className="grid h-11 w-11 flex-none place-items-center rounded-[var(--r-full)] bg-[var(--accent-subtle)] text-[var(--accent)]">
          <ShieldCheck className="h-6 w-6" />
        </span>
        <div>
          <p className="font-medium">{t(ask.purpose === "DISCOUNT" ? "counter.approveDiscount" : "counter.approveRefund", { amount: baht(ask.amount) })}</p>
          <p className="text-[0.9375rem] text-[var(--muted)]">{t("counter.approveHow")}</p>
        </div>
      </div>
      <label className="flex flex-col gap-1.5 text-[0.9375rem] font-medium">
        {t("counter.approveUser")}
        <input autoFocus className={FIELD} autoComplete="off" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.currentTarget.value)} />
      </label>
      <label className="flex flex-col gap-1.5 text-[0.9375rem] font-medium">
        {t("counter.approvePassword")}
        {/* "new-password": the browser of the till neither fills in nor keeps an admin's password */}
        <input type="password" className={FIELD} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.currentTarget.value)} />
      </label>
      {problem ? (
        <p role="alert" className={ALERT}>
          {problem}
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        <button type="button" className={cn(PRESS, "min-h-[3rem] px-4")} disabled={approve.isPending} onClick={onBack}>
          {t("counter.approveBack")}
        </button>
        <button type="submit" className={cn(GO_PRESS, "min-h-[3rem]")} disabled={!username.trim() || !password || approve.isPending}>
          {t(approve.isPending ? "counter.selling" : "counter.approveGo")}
        </button>
      </div>
    </form>
  );
}

export function ApprovalDialog({ open, ask, onApproved, onOpenChange }: { open: boolean; ask: ApprovalAsk; onApproved: (approval: CounterApproval) => void; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t("counter.approveTitle")} className={cn(DIALOG, "w-[min(32rem,94vw)] gap-4")}>
        <ApprovalForm ask={ask} onApproved={onApproved} onBack={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
