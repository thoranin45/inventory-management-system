"use client";

import * as React from "react";

import { useShowSaved } from "@/components/document-page/doc-trail";
import type { BillDetail } from "@/lib/api/schemas/payables";
import type { TrailStop } from "@/lib/doc-trail";
import { BillFormDrawer, type BillPreset } from "./bill-form";
import { VoucherDialog, type VoucherPreset } from "./voucher-form";

/**
 * The forms of what is owed to suppliers, shared by the lists and the pages of the
 * bills and of the purchase orders. `page`, and where it leads to, as in `useFinanceDrawers`.
 */
export function usePayablesDrawers(page: TrailStop | null = null) {
  const show = useShowSaved(page);
  const [open, setOpen] = React.useState<"bill" | "pay" | null>(null);
  const [bill, setBill] = React.useState<{ draft: BillDetail | null; preset: BillPreset | null }>({ draft: null, preset: null });
  const [payPreset, setPayPreset] = React.useState<VoucherPreset | null>(null);
  const close = (v: boolean) => (v ? undefined : setOpen(null));

  const goTo = (kind: "SUPPLIER_BILL" | "PAYMENT_VOUCHER", id: number) => {
    setOpen(null);
    show(kind, id);
  };
  const openVoucher = (id: number) => goTo("PAYMENT_VOUCHER", id);

  const drawers = (
    <>
      <BillFormDrawer open={open === "bill"} onOpenChange={close} draft={bill.draft} preset={bill.preset} onSaved={(saved) => goTo("SUPPLIER_BILL", saved.id)} />
      <VoucherDialog
        open={open === "pay"}
        onOpenChange={close}
        preset={payPreset}
        onSaved={page ? () => setOpen(null) : (voucher) => openVoucher(voucher.id)}
        onOpenVoucher={page ? openVoucher : undefined}
      />
    </>
  );
  return {
    /** null: a new bill, filled in from the order that `preset` names */
    openBillForm: (draft: BillDetail | null, preset: BillPreset | null = null) => {
      setBill({ draft, preset });
      setOpen("bill");
    },
    /** null: the supplier is chosen in the box */
    openPay: (preset: VoucherPreset | null) => {
      setPayPreset(preset);
      setOpen("pay");
    },
    drawers,
  };
}
