"use client";

import * as React from "react";
import { toast } from "sonner";

import { useStatusLabel } from "@/components/orders/status-label";
import { OrderActionDialog } from "@/components/orders/order-action-dialog";
import type { SalesMutationResult } from "@/lib/api/schemas/sales";
import { formatMoney } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import { useCancelSalesOrder, useCompleteSalesOrder, useConfirmSalesOrder, useShipSalesOrder } from "@/lib/query/sales";

export type SalesDialog = "confirm" | "ship" | "shipNow" | "complete" | "cancel";

/** The steps of a sales order that change its status, each asked once more in a dialog. */
export function SalesDialogs({
  id,
  soNumber,
  paid,
  open,
  onOpen,
  onConfirmed,
}: {
  id: number;
  soNumber: string;
  /** what the customer has paid, if the order is marked so */
  paid?: string;
  open: SalesDialog | null;
  onOpen: (dialog: SalesDialog | null) => void;
  onConfirmed: () => void;
}) {
  const t = useT();
  const statusLabel = useStatusLabel();
  const confirm = useConfirmSalesOrder();
  const ship = useShipSalesOrder("ship");
  const shipNow = useShipSalesOrder("ship-in-one-step");
  const complete = useCompleteSalesOrder();
  const cancel = useCancelSalesOrder();
  const about = { order: soNumber };
  const props = (dialog: SalesDialog) => ({ id, open: open === dialog, onOpenChange: (v: boolean) => onOpen(v ? dialog : null) });
  const shipped = (order: SalesMutationResult) =>
    toast.success(t("sales.shippedToast", about), {
      description: order.shipment_number ? t("sales.shipmentRef", { number: order.shipment_number }) : t("sales.statusShipped"),
    });

  return (
    <>
      <OrderActionDialog
        {...props("confirm")}
        title={t("sales.confirmTitle", about)}
        description={t("sales.confirmDescription")}
        effect="reserve"
        keep={t("sales.keepDraft")}
        action={t("sales.confirmOrder")}
        busy={t("sales.confirming")}
        failed={t("sales.confirmFailed")}
        mutation={confirm}
        onDone={(order) => {
          toast.success(t("sales.confirmedToast", about), { description: t("sales.statusNow", { status: statusLabel(order.status) }) });
          onConfirmed();
        }}
      />
      <OrderActionDialog
        {...props("ship")}
        title={t("sales.shipTitle", about)}
        description={t("sales.shipDescription")}
        effect="deduct"
        keep={t("sales.notYet")}
        action={t("sales.shipOrder")}
        busy={t("sales.shipping")}
        failed={t("sales.shipFailed")}
        mutation={ship}
        onDone={shipped}
      />
      {/* a small order that nobody has begun to pick: confirmed, taken as picked and packed, and shipped */}
      <OrderActionDialog
        {...props("shipNow")}
        title={t("sales.shipNowTitle", about)}
        description={t("sales.shipNowDescription")}
        effect="deduct"
        keep={t("sales.notYet")}
        action={t("sales.shipNow")}
        busy={t("sales.shipping")}
        failed={t("sales.shipFailed")}
        mutation={shipNow}
        onDone={shipped}
      />
      <OrderActionDialog
        {...props("complete")}
        title={t("sales.completeTitle", about)}
        description={t("sales.completeDescription")}
        effect="none"
        keep={t("sales.keepShipped")}
        action={t("sales.completeOrder")}
        busy={t("sales.completing")}
        failed={t("sales.completeFailed")}
        mutation={complete}
        onDone={() => toast.success(t("sales.completedToast", about))}
      />
      <OrderActionDialog
        {...props("cancel")}
        title={t("sales.cancelTitle", about)}
        description={t("sales.cancelDescription")}
        effect="release"
        keep={t("sales.keepOrder")}
        action={t("sales.cancelOrder")}
        busy={t("sales.cancelling")}
        failed={t("sales.cancelFailed")}
        danger
        mutation={cancel}
        onDone={() => toast.success(t("sales.cancelledToast", about))}
      >
        {paid ? <p className="mt-2 text-[13px] text-[var(--warning)]">{t("sales.cancelPaid", { amount: formatMoney(paid) })}</p> : null}
      </OrderActionDialog>
    </>
  );
}
