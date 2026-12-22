"use client";

import * as React from "react";
import { toast } from "sonner";

import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Banner } from "@/components/ui/states";
import { isApiError } from "@/lib/api/errors";
import type { FulfillmentHolder } from "@/lib/api/schemas/sales";
import { isAdmin } from "@/lib/auth/permissions";
import { formatBusinessDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { scanErrorKey } from "@/lib/order-copy";
import { useReleaseFulfillment, useTakeOverFulfillment } from "@/lib/query/sales";
import { heldByOther } from "./fulfillment-logic";

/**
 * Who is working on this order. The first scan takes it (the backend decides);
 * everyone else can look, but not scan, until it is released or the step is
 * done. An admin can take it over, or free it for another worker.
 */
export function FulfillmentHolderNote({
  orderId,
  holder,
  verbing,
  onChanged,
}: {
  orderId: number;
  holder: FulfillmentHolder | null | undefined;
  /** what the holder is doing, in the UI language ("picking") */
  verbing: string;
  /** the holder changed: show the server's counts */
  onChanged: () => void;
}) {
  const { t, locale } = useI18n();
  const { user } = useSession();
  const release = useReleaseFulfillment();
  const takeOver = useTakeOverFulfillment();
  const [asking, setAsking] = React.useState<"release" | "takeOver" | null>(null);
  if (!holder) return null;

  const name = holder.username ?? t("fulfil.holderUnknown");
  const busy = release.isPending || takeOver.isPending;
  const run = (action: "release" | "takeOver") => {
    (action === "release" ? release : takeOver).mutate(orderId, {
      onSuccess: () => toast.success(t(action === "release" ? "fulfil.releasedToast" : "fulfil.takenOverToast")),
      onError: (err) => {
        const key = isApiError(err) ? scanErrorKey(err.message) : null;
        toast.error(t("fulfil.holderFailed"), {
          description: key ? t(key) : isApiError(err) ? err.userMessage : undefined,
        });
      },
      onSettled: () => {
        setAsking(null);
        onChanged();
      },
    });
  };

  if (!heldByOther(holder, user.id)) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px]">
        <span role="status">{t("fulfil.heldByYou")}</span>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => run("release")}>
          {t("fulfil.releaseMine")}
        </Button>
      </div>
    );
  }

  return (
    <>
      <Banner
        tone="warning"
        title={t("fulfil.heldByTitle", { name, verbing })}
        actions={
          isAdmin(user.role) ? (
            <>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => setAsking("takeOver")}>
                {t("fulfil.takeOver")}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsking("release")}>
                {t("fulfil.releaseTheirs")}
              </Button>
            </>
          ) : undefined
        }
      >
        {holder.since ? <p>{t("fulfil.heldSince", { at: formatBusinessDateTime(holder.since, locale) })}</p> : null}
        <p>{t("fulfil.heldByBody", { name })}</p>
      </Banner>

      <Dialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        <DialogContent
          title={asking === "release" ? t("fulfil.releaseAskTitle") : t("fulfil.takeOverAskTitle")}
          description={asking === "release" ? t("fulfil.releaseAskBody", { name }) : t("fulfil.takeOverAskBody", { name })}
        >
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button variant="ghost">{t("common.close")}</Button>
            </DialogClose>
            <Button variant="primary" disabled={busy} onClick={() => asking && run(asking)}>
              {asking === "release" ? t("fulfil.releaseTheirs") : t("fulfil.takeOver")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
