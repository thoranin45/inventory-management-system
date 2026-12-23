"use client";

import { Copy } from "lucide-react";
import { toast } from "sonner";

import { passwordFieldClass } from "@/components/account/change-password-form";
import { Button } from "@/components/ui/button";
import { DialogContent } from "@/components/ui/dialog";
import { useI18n } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { FormAlert, type FormError } from "./parts";

/** A text to copy elsewhere, with a button that does it. */
export function CopyField({ id, label, value }: { id: string; label: string; value: string }) {
  const { t } = useI18n();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t("integrations.copied"));
    } catch {
      toast.error(t("integrations.copyFailed"));
    }
  };
  return (
    <div className="flex flex-col gap-[5px]">
      <label htmlFor={id} className="text-[12px] font-medium">
        {label}
      </label>
      <div className="flex gap-2">
        <input id={id} readOnly className={cn(passwordFieldClass, "mono select-all")} value={value} onFocus={(e) => e.currentTarget.select()} />
        <Button type="button" className="h-[38px] flex-none max-[1023.98px]:h-11" onClick={() => void copy()}>
          <Copy aria-hidden className="h-4 w-4" />
          {t("integrations.copy")}
        </Button>
      </div>
    </div>
  );
}

/** Shown once, right after a webhook secret or an API key is made. */
export function SecretDialog({
  title,
  lede,
  label,
  value,
  hint,
  onClose,
}: {
  title: string;
  lede: string;
  label: string;
  value: string;
  hint: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <DialogContent title={title} description={lede} className="w-[min(560px,94vw)]">
      <div className="flex flex-col gap-4">
        <CopyField id="shown-once" label={label} value={value} />
        <p className="text-[12.5px] text-[var(--muted)]">{hint}</p>
        <div className="flex justify-end">
          <Button type="button" variant="primary" onClick={onClose}>
            {t("integrations.secretDone")}
          </Button>
        </div>
      </div>
    </DialogContent>
  );
}

export function ConfirmDialog({
  title,
  body,
  danger,
  busy,
  confirmLabel,
  onConfirm,
  onClose,
  error,
}: {
  title: string;
  body: string;
  danger?: boolean;
  busy: boolean;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
  error: FormError | null;
}) {
  const { t } = useI18n();
  return (
    <DialogContent title={title} description={body}>
      <FormAlert error={error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>
          {t("integrations.cancel")}
        </Button>
        <Button type="button" variant={danger ? "danger" : "primary"} disabled={busy} onClick={onConfirm}>
          {busy ? t("integrations.saving") : confirmLabel}
        </Button>
      </div>
    </DialogContent>
  );
}
