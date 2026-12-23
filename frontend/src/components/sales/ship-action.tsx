"use client";

import * as React from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { ActionError, StockEffect } from "@/components/orders/order-dialog-parts";
import { useOrderCopy } from "@/components/orders/use-order-copy";
import { isApiError } from "@/lib/api/errors";
import { isAdmin, isWarehouse, type Role } from "@/lib/auth/permissions";
import { useT } from "@/lib/i18n/client";
import { shipErrorMessage } from "@/lib/order-copy";
import { useShipSalesOrder } from "@/lib/query/sales";
import { ONE_STEP_SHIP_STATUSES, SHIP_STARTABLE_STATUS } from "@/lib/api/schemas/sales";

/**
 * Ship action for a READY_TO_SHIP order. `POST /sales-orders/{id}/ship` takes
 * no body — the backend generates the shipment number. The order is never
 * shown as shipped until the backend confirms. R5: the dialog states the
 * verified stock effect (on hand and reservation both deducted).
 *
 * `oneStep` is the same action for a small order that nobody has begun to pick:
 * the backend confirms it, takes it as picked and packed, and ships it (admin).
 */
export function ShipAction({
  id,
  status,
  soNumber,
  role,
  onShipped,
  oneStep = false,
}: {
  id: number;
  status: string;
  soNumber: string | null;
  role: Role;
  onShipped?: (shipmentNumber: string | null | undefined) => void;
  oneStep?: boolean;
}) {
  const t = useT();
  const copy = useOrderCopy();
  const ship = useShipSalesOrder(oneStep ? "ship-in-one-step" : "ship");
  const [open, setOpen] = React.useState(false);

  const upper = status.toUpperCase();
  const allowed = oneStep
    ? isAdmin(role) && (ONE_STEP_SHIP_STATUSES as readonly string[]).includes(upper)
    : (isAdmin(role) || isWarehouse(role)) && upper === SHIP_STARTABLE_STATUS;
  if (!allowed) return null;
  const label = t(oneStep ? "sales.shipNow" : "sales.shipOrder");
  const target = soNumber ?? t("sales.thisOrder");

  const errorText = (message: string, userMessage: string) => {
    const m = shipErrorMessage(message);
    return m ? copy(m) : userMessage;
  };
  const err = ship.isError && isApiError(ship.error) ? ship.error : null;
  const errCopy = err ? errorText(err.message, err.userMessage) : null;

  const run = () =>
    ship.mutate(id, {
      onSuccess: (data) => {
        setOpen(false);
        toast.success(t("sales.shippedToast", { order: data.so_number ?? soNumber ?? t("sales.order") }), {
          description: data.shipment_number ? t("sales.shipmentRef", { number: data.shipment_number }) : t("sales.statusShipped"),
        });
        onShipped?.(data.shipment_number);
      },
      onError: (error) => {
        const msg = isApiError(error) ? errorText(error.message, error.userMessage) : t("sales.shipFailedFallback");
        const rid = isApiError(error) ? error.requestId : undefined;
        toast.error(t("sales.shipFailed"), { description: rid ? `${msg} · ${t("task.requestRef", { id: rid })}` : msg });
      },
    });

  return (
    <>
      <Button variant={oneStep ? "secondary" : "primary"} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={t(oneStep ? "sales.shipNowTitle" : "sales.shipTitle", { order: target })}
          description={t(oneStep ? "sales.shipNowDescription" : "sales.shipDescription")}
        >
          <StockEffect kind="deduct" />
          {errCopy ? <ActionError message={errCopy} requestId={err?.requestId} className="mt-2" /> : null}
          <div className="mt-2 flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button variant="ghost">{t("sales.notYet")}</Button>
            </DialogClose>
            <Button variant="primary" onClick={run} disabled={ship.isPending}>
              {ship.isPending ? t("sales.shipping") : label}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
