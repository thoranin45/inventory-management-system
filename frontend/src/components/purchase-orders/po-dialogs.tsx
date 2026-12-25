"use client";

import * as React from "react";
import { toast } from "sonner";

import { useStatusLabel } from "@/components/orders/status-label";
import { OrderActionDialog } from "@/components/orders/order-action-dialog";
import { useT } from "@/lib/i18n/client";
import { useCancelPurchaseOrder, useConfirmPurchaseOrder } from "@/lib/query/purchase-orders";

export type PurchaseDialog = "confirm" | "cancel";

/** Confirm and cancel, each asked once more in a dialog. Neither changes stock. */
export function PurchaseDialogs({
  id,
  poNumber,
  open,
  onOpen,
}: {
  id: number;
  poNumber: string;
  open: PurchaseDialog | null;
  onOpen: (dialog: PurchaseDialog | null) => void;
}) {
  const t = useT();
  const statusLabel = useStatusLabel();
  const about = { order: poNumber };
  const props = (dialog: PurchaseDialog) => ({ id, open: open === dialog, onOpenChange: (v: boolean) => onOpen(v ? dialog : null) });
  return (
    <>
      <OrderActionDialog
        {...props("confirm")}
        title={t("sales.confirmTitle", about)}
        description={t("po.confirmDescription")}
        effect="none"
        keep={t("sales.keepDraft")}
        action={t("sales.confirmOrder")}
        busy={t("sales.confirming")}
        failed={t("po.confirmFailed")}
        mutation={useConfirmPurchaseOrder()}
        onDone={(order) =>
          toast.success(t("po.confirmedToast", about), { description: t("sales.statusNow", { status: statusLabel(order.status) }) })
        }
      />
      <OrderActionDialog
        {...props("cancel")}
        title={t("sales.cancelTitle", about)}
        description={t("po.cancelDescription")}
        effect="none"
        keep={t("sales.keepOrder")}
        action={t("sales.cancelOrder")}
        busy={t("sales.cancelling")}
        failed={t("po.cancelFailed")}
        danger
        mutation={useCancelPurchaseOrder()}
        onDone={() => toast.success(t("po.cancelledToast", about))}
      />
    </>
  );
}
