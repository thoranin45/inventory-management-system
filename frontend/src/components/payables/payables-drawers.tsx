"use client";

import * as React from "react";

import type { BillDetail } from "@/lib/api/schemas/payables";
import { BillDetailDrawer } from "./bill-detail";
import { BillFormDrawer } from "./bill-form";
import { VoucherDetailDrawer } from "./voucher-detail";
import { VoucherFormDrawer, type VoucherPreset } from "./voucher-form";

type Kind = "bill" | "billForm" | "voucher" | "pay";

/**
 * F4b drawers (supplier bill + form, payment voucher + pay form) shared by the
 * payables lists. Only one is open at a time; closing keeps the id for the animation.
 */
export function usePayablesDrawers() {
  const [open, setOpen] = React.useState<Kind | null>(null);
  const [billId, setBillId] = React.useState<number | null>(null);
  const [billDraft, setBillDraft] = React.useState<BillDetail | null>(null);
  const [voucherId, setVoucherId] = React.useState<number | null>(null);
  const [payPreset, setPayPreset] = React.useState<VoucherPreset | null>(null);

  const openBill = React.useCallback((id: number) => {
    setBillId(id);
    setOpen("bill");
  }, []);
  const openBillForm = React.useCallback((draft: BillDetail | null) => {
    setBillDraft(draft);
    setOpen("billForm");
  }, []);
  const openVoucher = React.useCallback((id: number) => {
    setVoucherId(id);
    setOpen("voucher");
  }, []);
  const openPay = React.useCallback((preset: VoucherPreset | null) => {
    setPayPreset(preset);
    setOpen("pay");
  }, []);
  const close = (v: boolean) => (v ? undefined : setOpen(null));

  const drawers = (
    <>
      <BillDetailDrawer
        id={billId}
        open={open === "bill"}
        onOpenChange={close}
        onEdit={openBillForm}
        onPay={(bill) => openPay({ supplierId: bill.supplier_id, supplierName: bill.supplier_name ?? null, billId: bill.id })}
        onOpenVoucher={openVoucher}
      />
      <BillFormDrawer open={open === "billForm"} onOpenChange={close} draft={billDraft} onSaved={(bill) => openBill(bill.id)} />
      <VoucherDetailDrawer id={voucherId} open={open === "voucher"} onOpenChange={close} onOpenBill={openBill} />
      <VoucherFormDrawer open={open === "pay"} onOpenChange={close} preset={payPreset} onSaved={(v) => openVoucher(v.id)} />
    </>
  );
  return { openBill, openBillForm, openVoucher, openPay, drawers };
}
