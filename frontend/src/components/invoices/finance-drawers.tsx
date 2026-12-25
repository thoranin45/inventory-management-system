"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { BillingFormDrawer } from "@/components/payments/billing-form";
import { PaymentDialog, type PaymentPreset } from "@/components/payments/receipt-form";
import type { PageKind } from "@/lib/api/schemas/document-trail";
import type { AdjustmentDetail } from "@/lib/api/schemas/invoices";
import type { BillingDetail } from "@/lib/api/schemas/payments";
import { documentHref, followTrail, same, startTrail, type TrailStop } from "@/lib/doc-trail";
import { AdjustmentFormDrawer } from "./adjustment-form";
import { ServiceInvoiceDrawer } from "./service-invoice-form";

type Form = "service" | "adjustment" | "payment" | "billing";

/**
 * The forms of the finance documents, shared by their lists and pages. One is
 * open at a time; what was opened is kept, so that a form still has its content
 * while it goes away. What is saved is shown on its own page.
 *
 * `page`: the document whose page the forms are over; null on a list. A payment
 * taken there leaves that page where it is: it says what is still owed.
 */
export function useFinanceDrawers(page: TrailStop | null = null) {
  const router = useRouter();
  const [open, setOpen] = React.useState<Form | null>(null);
  const [adjusted, setAdjusted] = React.useState<{ invoiceId: number; draft: AdjustmentDetail | null } | null>(null);
  const [payPreset, setPayPreset] = React.useState<PaymentPreset | null>(null);
  const [billingDraft, setBillingDraft] = React.useState<BillingDetail | null>(null);
  const close = (v: boolean) => (v ? undefined : setOpen(null));

  const goTo = (kind: PageKind, id: number) => {
    setOpen(null);
    if (page && same(page, { kind, id })) return;
    if (page) followTrail();
    else startTrail(kind);
    router.push(documentHref(kind, id));
  };
  const openReceipt = (id: number) => goTo("PAYMENT_RECEIPT", id);

  const drawers = (
    <>
      <ServiceInvoiceDrawer open={open === "service"} onOpenChange={close} onSaved={(invoice) => goTo("INVOICE", invoice.id)} />
      <AdjustmentFormDrawer
        open={open === "adjustment"}
        onOpenChange={close}
        invoiceId={adjusted?.invoiceId ?? null}
        draft={adjusted?.draft ?? null}
        onSaved={(note) => goTo("ADJUSTMENT_NOTE", note.id)}
      />
      <PaymentDialog
        open={open === "payment"}
        onOpenChange={close}
        preset={payPreset}
        onSaved={page ? () => setOpen(null) : (receipt) => openReceipt(receipt.id)}
        onOpenReceipt={page ? openReceipt : undefined}
      />
      <BillingFormDrawer open={open === "billing"} onOpenChange={close} draft={billingDraft} onSaved={(note) => goTo("BILLING_NOTE", note.id)} />
    </>
  );
  return {
    goTo,
    openServiceForm: () => setOpen("service"),
    /** null: a new note for the invoice */
    openAdjustmentForm: (invoiceId: number, draft: AdjustmentDetail | null) => {
      setAdjusted({ invoiceId, draft });
      setOpen("adjustment");
    },
    /** null: the customer is chosen in the box */
    openPayment: (preset: PaymentPreset | null) => {
      setPayPreset(preset);
      setOpen("payment");
    },
    openBillingForm: (draft: BillingDetail | null) => {
      setBillingDraft(draft);
      setOpen("billing");
    },
    drawers,
  };
}
