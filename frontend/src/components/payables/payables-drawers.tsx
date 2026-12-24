"use client";

import * as React from "react";

import { PanelHostProvider, type PanelHost } from "@/components/document-page/doc-trail";
import type { BillDetail } from "@/lib/api/schemas/payables";
import { followTrail, same, type TrailStop } from "@/lib/doc-trail";
import { BillDetailDrawer } from "./bill-detail";
import { BillFormDrawer, type BillPreset } from "./bill-form";
import { VoucherDetailDrawer } from "./voucher-detail";
import { VoucherFormDrawer, type VoucherPreset } from "./voucher-form";

type Kind = "bill" | "billForm" | "voucher" | "pay";

/**
 * F4b drawers (supplier bill + form, payment voucher + pay form) shared by the
 * payables lists. Only one is open at a time; closing keeps the id for the animation.
 * `page` and `followTrail` as in useFinanceDrawers.
 */
export function usePayablesDrawers(page: TrailStop | null = null) {
  const [open, setOpen] = React.useState<Kind | null>(null);
  const [billId, setBillId] = React.useState<number | null>(null);
  const [billDraft, setBillDraft] = React.useState<BillDetail | null>(null);
  const [billPreset, setBillPreset] = React.useState<BillPreset | null>(null);
  const [voucherId, setVoucherId] = React.useState<number | null>(null);
  const [payPreset, setPayPreset] = React.useState<VoucherPreset | null>(null);

  const openBill = React.useCallback((id: number) => {
    setBillId(id);
    setOpen("bill");
  }, []);
  const openBillForm = React.useCallback((draft: BillDetail | null, preset: BillPreset | null = null) => {
    setBillDraft(draft);
    setBillPreset(preset);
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

  const host: PanelHost = {
    page,
    close: () => setOpen(null),
    open: (stop) => {
      if (page && same(stop, page)) setOpen(null);
      else if (stop.kind === "SUPPLIER_BILL") openBill(stop.id);
      else if (stop.kind === "PAYMENT_VOUCHER") openVoucher(stop.id);
      else return false;
      return true;
    },
  };
  const follow = (openFn: (id: number) => void) => (id: number) => {
    followTrail();
    openFn(id);
  };

  const drawers = (
    <PanelHostProvider value={host}>
      <BillDetailDrawer
        id={billId}
        open={open === "bill"}
        onOpenChange={close}
        onEdit={(bill) => openBillForm(bill)}
        onPay={(bill) => openPay({ supplierId: bill.supplier_id, supplierName: bill.supplier_name ?? null, billId: bill.id })}
        onOpenVoucher={follow(openVoucher)}
      />
      <BillFormDrawer
        open={open === "billForm"}
        onOpenChange={close}
        draft={billDraft}
        preset={billPreset}
        onSaved={(bill) => (billPreset ? follow(openBill) : openBill)(bill.id)}
      />
      <VoucherDetailDrawer id={voucherId} open={open === "voucher"} onOpenChange={close} onOpenBill={follow(openBill)} />
      <VoucherFormDrawer open={open === "pay"} onOpenChange={close} preset={payPreset} onSaved={(v) => (payPreset ? follow(openVoucher) : openVoucher)(v.id)} />
    </PanelHostProvider>
  );
  return { host, isOpen: open !== null, openBill, openBillForm, openVoucher, openPay, drawers };
}
