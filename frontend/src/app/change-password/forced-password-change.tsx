"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { ChangePasswordForm } from "@/components/account/change-password-form";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n/client";

/** Heading, form and a way out (sign out) for the forced password change. */
export function ForcedPasswordChange({ username }: { username: string }) {
  const t = useT();
  const router = useRouter();
  const [leaving, setLeaving] = React.useState(false);

  const signOut = async () => {
    setLeaving(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      router.replace("/login");
    }
  };

  return (
    <>
      <h1 className="text-[18px] font-semibold">{t("account.forcedTitle")}</h1>
      <p className="mt-1 mb-5 text-[12.5px] text-[var(--muted)]">{t("account.forcedLede", { name: username })}</p>
      <ChangePasswordForm
        autoFocus
        currentLabel={t("account.temporaryPassword")}
        onDone={() => {
          toast.success(t("account.changed"));
          router.replace("/dashboard");
          router.refresh();
        }}
      />
      <Button variant="ghost" className="mt-3 w-full" disabled={leaving} onClick={() => void signOut()}>
        {t("account.signOut")}
      </Button>
    </>
  );
}
