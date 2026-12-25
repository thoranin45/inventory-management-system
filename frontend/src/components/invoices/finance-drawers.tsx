"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import type { AdjustmentDetail, InvoiceDetail } from "@/lib/api/schemas/invoices";
import type { BillingDetail } from "@/lib/api/schemas/payments";
import { PanelHostProvider, type PanelHost } from "@/components/document-page/doc-trail";
import { QuotationDetailDrawer } from "@/components/quotations/quotation-detail";
import { documentHref, followTrail, same, type TrailStop } from "@/lib/doc-trail";
import { BillingDetailDrawer } from "@/components/payments/billing-detail";
import { BillingFormDrawer } from "@/components/payments/billing-form";
import { ReceiptDetailDrawer } from "@/components/payments/receipt-detail";
import { ReceiptFormDrawer, type PaymentPreset } from "@/components/payments/receipt-form";
import { AdjustmentDetailDrawer } from "./adjustment-detail";
import { AdjustmentFormDrawer } from "./adjustment-form";
import { InvoiceDetailDrawer } from "./invoice-detail";
import { ServiceInvoiceDrawer } from "./service-invoice-form";

type Kind = "quotation" | "invoice" | "service" | "note" | "form" | "receipt" | "pay" | "billing" | "billingForm";

/**
 * The finance drawers (invoice, services-only invoice form, adjustment note + form, receipt + record payment,
 * billing note + form) shared by every finance list. Only one is open at a time;
 * closing one keeps its id so the closing animation still has content.
 *
 * `page`: the order whose page the drawers are over. A document opened from
 * another one is added to the trail (`followTrail`); one opened from a list
 * starts it there.
 */
export function useFinanceDrawers(page: TrailStop | null = null) {
  const router = useRouter();
  const [open, setOpen] = React.useState<Kind | null>(null);
  const [invoiceId, setInvoiceId] = React.useState<number | null>(null);
  const [noteId, setNoteId] = React.useState<number | null>(null);
  const [form, setForm] = React.useState<{ invoiceId: number; draft: AdjustmentDetail | null } | null>(null);
  const [receiptId, setReceiptId] = React.useState<number | null>(null);
  const [payPreset, setPayPreset] = React.useState<PaymentPreset | null>(null);
  const [billingId, setBillingId] = React.useState<number | null>(null);
  const [billingDraft, setBillingDraft] = React.useState<BillingDetail | null>(null);

  const [quotationId, setQuotationId] = React.useState<number | null>(null);

  const openQuotation = React.useCallback((id: number) => {
    setQuotationId(id);
    setOpen("quotation");
  }, []);
  const openInvoice = React.useCallback((id: number) => {
    setInvoiceId(id);
    setOpen("invoice");
  }, []);
  const openServiceForm = React.useCallback(() => setOpen("service"), []);
  const openNote = React.useCallback((id: number) => {
    setNoteId(id);
    setOpen("note");
  }, []);
  const openForm = React.useCallback((invoice: number, draft: AdjustmentDetail | null) => {
    setForm({ invoiceId: invoice, draft });
    setOpen("form");
  }, []);
  const openReceipt = React.useCallback((id: number) => {
    setReceiptId(id);
    setOpen("receipt");
  }, []);
  const openPayment = React.useCallback((preset: PaymentPreset | null) => {
    setPayPreset(preset);
    setOpen("pay");
  }, []);
  const openBilling = React.useCallback((id: number) => {
    setBillingId(id);
    setOpen("billing");
  }, []);
  const openBillingForm = React.useCallback((draft: BillingDetail | null) => {
    setBillingDraft(draft);
    setOpen("billingForm");
  }, []);
  const close = (v: boolean) => (v ? undefined : setOpen(null));

  const host: PanelHost = {
    page,
    close: () => setOpen(null),
    open: (stop) => {
      if (page && same(stop, page)) setOpen(null);
      else if (stop.kind === "QUOTATION") openQuotation(stop.id);
      else if (stop.kind === "INVOICE") openInvoice(stop.id);
      else if (stop.kind === "ADJUSTMENT_NOTE") openNote(stop.id);
      else if (stop.kind === "PAYMENT_RECEIPT") openReceipt(stop.id);
      else if (stop.kind === "BILLING_NOTE") openBilling(stop.id);
      else return false;
      return true;
    },
  };
  /** from the document in one drawer to another */
  const follow = (openFn: (id: number) => void) => (id: number) => {
    followTrail();
    openFn(id);
  };
  // changing or copying a quotation is work for its own page
  const toQuotations = (id: number) => {
    followTrail();
    router.push(documentHref("QUOTATION", id));
  };

  const drawers = (
    <PanelHostProvider value={host}>
      <QuotationDetailDrawer
        id={quotationId}
        open={open === "quotation"}
        onOpenChange={close}
        onEdit={(q) => toQuotations(q.id)}
        onOpenOther={(id) => toQuotations(id)}
      />
      <InvoiceDetailDrawer
        id={invoiceId}
        open={open === "invoice"}
        onOpenChange={close}
        onAdjust={(inv: InvoiceDetail) => openForm(inv.id, null)}
        onOpenAdjustment={follow(openNote)}
        onRecordPayment={(inv: InvoiceDetail) =>
          openPayment({ customerId: inv.customer_id, customerName: inv.customer_name ?? null, invoiceId: inv.id })
        }
        onOpenReceipt={follow(openReceipt)}
      />
      <ServiceInvoiceDrawer open={open === "service"} onOpenChange={close} onSaved={(inv) => openInvoice(inv.id)} />
      <AdjustmentDetailDrawer
        id={noteId}
        open={open === "note"}
        onOpenChange={close}
        onEdit={(note) => openForm(note.invoice_id, note)}
        onOpenInvoice={follow(openInvoice)}
      />
      <AdjustmentFormDrawer
        open={open === "form"}
        onOpenChange={close}
        invoiceId={form?.invoiceId ?? null}
        draft={form?.draft ?? null}
        onSaved={(note) => follow(openNote)(note.id)}
      />
      <ReceiptDetailDrawer id={receiptId} open={open === "receipt"} onOpenChange={close} onOpenInvoice={follow(openInvoice)} />
      <ReceiptFormDrawer open={open === "pay"} onOpenChange={close} preset={payPreset} onSaved={(rc) => (payPreset ? follow(openReceipt) : openReceipt)(rc.id)} />
      <BillingDetailDrawer
        id={billingId}
        open={open === "billing"}
        onOpenChange={close}
        onEdit={openBillingForm}
        onOpenInvoice={follow(openInvoice)}
      />
      <BillingFormDrawer
        open={open === "billingForm"}
        onOpenChange={close}
        draft={billingDraft}
        onSaved={(note) => openBilling(note.id)}
      />
    </PanelHostProvider>
  );
  return { host, isOpen: open !== null, openInvoice, openServiceForm, openNote, openForm, openReceipt, openPayment, openBilling, openBillingForm, drawers };
}

/** Opens the document named by `?open=<id>` once (the SO "Create invoice" button links here). */
export function useOpenFromUrl(param: string | null, openFn: (id: number) => void) {
  const done = React.useRef(false);
  React.useEffect(() => {
    if (done.current || !param) return;
    const id = Number(param);
    if (Number.isInteger(id) && id > 0) {
      done.current = true;
      openFn(id);
    }
  }, [param, openFn]);
}
