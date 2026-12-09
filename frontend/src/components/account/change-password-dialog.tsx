"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useT } from "@/lib/i18n/client";
import { ChangePasswordForm } from "./change-password-form";

/** Go-live G2: "Change password" from the user menu (and the Users page, for yourself). */
export function ChangePasswordDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  const router = useRouter();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <DialogContent title={t("account.changePassword")} description={t("account.changePasswordLede")}>
          <ChangePasswordForm
            autoFocus
            onDone={() => {
              toast.success(t("account.changed"));
              onOpenChange(false);
              // The session cookie now holds the new token; refresh server data with it.
              router.refresh();
            }}
          />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
