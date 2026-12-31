"use client";

import * as React from "react";
import { Pencil, StickyNote, Truck } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ActionError } from "@/components/orders/order-dialog-parts";
import { isApiError } from "@/lib/api/errors";
import { CARRIERS, DELIVERY_EDITABLE_STATUSES, type OrderDetails, type SalesOrderDetail } from "@/lib/api/schemas/sales";
import { isAdmin, type Role } from "@/lib/auth/permissions";
import { businessToday, formatDisplayDate, thaiDateHint } from "@/lib/business-date";
import { useI18n, useT } from "@/lib/i18n/client";
import { useUpdateDelivery, useUpdateOrderDetails } from "@/lib/query/sales";
import { cn } from "@/lib/utils";

/**
 * What a sales order says besides its goods: the customer's PO number, the
 * promised date and our own notes (admin), and the courier and the tracking
 * number (whoever hands the parcel over). The notes are never printed.
 */

export const detailInputCls =
  "min-h-11 w-full rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[16px] outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)] min-[768px]:text-[13px]";

export const NO_DETAILS: OrderDetails = { customer_reference: "", promised_date: "", notes: "" };

export function detailsOf(order: Partial<Record<keyof OrderDetails, string | null>>): OrderDetails {
  return { customer_reference: order.customer_reference ?? "", promised_date: order.promised_date ?? "", notes: order.notes ?? "" };
}

export function Labelled({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[12px] font-semibold text-[var(--muted)]">
        {label}
      </label>
      {children}
      {hint ? <span className="text-[11px] text-[var(--faint)]">{hint}</span> : null}
    </div>
  );
}

export function OrderDetailsFields({ idPrefix, value, onChange }: { idPrefix: string; value: OrderDetails; onChange: (next: OrderDetails) => void }) {
  const { t, locale } = useI18n();
  const set = (name: keyof OrderDetails) => (v: string) => onChange({ ...value, [name]: v });
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-x-6 gap-y-3 min-[560px]:grid-cols-2">
        <Labelled id={`${idPrefix}-po`} label={t("sales.customerReference")}>
          <input
            id={`${idPrefix}-po`}
            className={detailInputCls}
            autoComplete="off"
            maxLength={100}
            value={value.customer_reference}
            onChange={(e) => set("customer_reference")(e.currentTarget.value)}
          />
        </Labelled>
        <Labelled id={`${idPrefix}-promised`} label={t("sales.promisedDate")} hint={thaiDateHint(value.promised_date, locale)}>
          <DateInput id={`${idPrefix}-promised`} className="[&_.wc-field]:h-11" value={value.promised_date} onChange={set("promised_date")} />
        </Labelled>
      </div>
      <Labelled id={`${idPrefix}-notes`} label={t("sales.orderNotes")} hint={t("sales.orderNotesHint")}>
        <textarea
          id={`${idPrefix}-notes`}
          className={cn(detailInputCls, "min-h-[64px] py-2")}
          maxLength={1000}
          value={value.notes}
          onChange={(e) => set("notes")(e.currentTarget.value)}
        />
      </Labelled>
    </div>
  );
}

/** Our own note on the order, where whoever opens it sees it first. */
export function OrderNotes({ notes }: { notes: string }) {
  const t = useT();
  return (
    <div className="flex items-start gap-2 rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface-sunken)] p-3 text-[13px]">
      <StickyNote aria-hidden className="mt-[2px] h-4 w-4 flex-none text-[var(--muted)]" />
      <span className="min-w-0 whitespace-pre-line">
        <span className="sr-only">{t("sales.orderNotes")}: </span>
        {notes}
      </span>
    </div>
  );
}

/** The promised day; one that has passed while the goods are still here is marked. */
export function PromisedDate({ iso, status }: { iso: string; status: string }) {
  const { t, locale } = useI18n();
  const late = iso < businessToday() && !["SHIPPED", "COMPLETED", "CANCELLED"].includes(status.toUpperCase());
  return (
    <span className={cn("mono whitespace-nowrap", late && "font-medium text-[var(--warning)]")}>
      {formatDisplayDate(iso, locale)}
      {late ? <span className="ml-1 text-[11px]">{t("sales.promisedLate")}</span> : null}
    </span>
  );
}

/** A small form in a dialog. `onSave` answers false when the form itself is not right yet. */
export function SaveDialog({
  title,
  description,
  pending,
  onSave,
  onClose,
  children,
}: {
  title: string;
  description: string;
  pending: boolean;
  onSave: () => Promise<unknown>;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const t = useT();
  const [failure, setFailure] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [submitting, setSubmitting] = React.useState(false); // onSave may have work to do before its request
  const busy = pending || submitting;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation(); // the page's own form may be around this one
    setFailure(null);
    setSubmitting(true);
    try {
      if ((await onSave()) === false) return;
      toast.success(t("sales.detailsSaved"));
      onClose();
    } catch (error) {
      setFailure(isApiError(error) ? { message: error.userMessage, requestId: error.requestId } : { message: t("common.somethingWrong") });
    } finally {
      setSubmitting(false);
    }
  };
  return (
    <DialogContent title={title} description={description} className="w-[min(560px,94vw)]">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {children}
        {failure ? <ActionError message={failure.message} requestId={failure.requestId} /> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("orders.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? t("sales.saving") : t("sales.saveDetails")}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}

function DetailsDialog({ order, onClose }: { order: SalesOrderDetail; onClose: () => void }) {
  const t = useT();
  const save = useUpdateOrderDetails();
  const [value, setValue] = React.useState(() => detailsOf(order));
  return (
    <SaveDialog
      title={t("sales.detailsTitle")}
      description={t("sales.detailsBody")}
      pending={save.isPending}
      onSave={() => save.mutateAsync({ id: order.id, details: value })}
      onClose={onClose}
    >
      <OrderDetailsFields idPrefix="so-details" value={value} onChange={setValue} />
    </SaveDialog>
  );
}

function DeliveryDialog({ order, onClose }: { order: SalesOrderDetail; onClose: () => void }) {
  const t = useT();
  const save = useUpdateDelivery();
  const [carrier, setCarrier] = React.useState(order.carrier ?? "");
  const [tracking, setTracking] = React.useState(order.tracking_number ?? "");
  return (
    <SaveDialog
      title={t("sales.deliveryTitle")}
      description={t("sales.deliveryBody")}
      pending={save.isPending}
      onSave={() => save.mutateAsync({ id: order.id, delivery: { carrier, tracking_number: tracking } })}
      onClose={onClose}
    >
      <Labelled id="so-carrier" label={t("sales.carrier")}>
        <input
          id="so-carrier"
          className={detailInputCls}
          autoComplete="off"
          maxLength={100}
          value={carrier}
          onChange={(e) => setCarrier(e.currentTarget.value)}
        />
        <div className="mt-1 flex flex-wrap gap-[6px]">
          {[...CARRIERS, t("sales.carrierOwn")].map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={carrier === name}
              onClick={() => setCarrier(name)}
              className={cn(
                "min-h-8 rounded-full border px-3 text-[12px] transition-colors",
                carrier === name
                  ? "border-[var(--accent)] bg-[var(--accent-subtle)] font-medium text-[var(--accent)]"
                  : "border-[var(--border)] text-[var(--muted)] hover:border-[var(--border-strong)] hover:text-[var(--foreground)]",
              )}
            >
              {name}
            </button>
          ))}
        </div>
      </Labelled>
      <Labelled id="so-tracking" label={t("sales.trackingNumber")}>
        <input
          id="so-tracking"
          className={cn(detailInputCls, "mono")}
          autoComplete="off"
          maxLength={100}
          value={tracking}
          onChange={(e) => setTracking(e.currentTarget.value)}
        />
      </Labelled>
    </SaveDialog>
  );
}

/** "Change details" (admin) and "Tracking number" (warehouse too), each with its dialog. */
export function DetailsButton({ order, role }: { order: SalesOrderDetail; role: Role }) {
  const t = useT();
  const [open, setOpen] = React.useState(false);
  if (!isAdmin(role) || order.status.toUpperCase() === "CANCELLED") return null;
  return (
    <>
      <Button size="sm" variant="ghost" className="flex-none" onClick={() => setOpen(true)}>
        <Pencil aria-hidden className="h-4 w-4" />
        {t("sales.detailsEdit")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        {open ? <DetailsDialog order={order} onClose={() => setOpen(false)} /> : null}
      </Dialog>
    </>
  );
}

export function DeliveryButton({ order }: { order: SalesOrderDetail }) {
  const t = useT();
  const [open, setOpen] = React.useState(false);
  if (!(DELIVERY_EDITABLE_STATUSES as readonly string[]).includes(order.status.toUpperCase())) return null;
  return (
    <>
      <Button size="sm" variant="ghost" className="flex-none" onClick={() => setOpen(true)}>
        <Truck aria-hidden className="h-4 w-4" />
        {t(order.tracking_number || order.carrier ? "sales.deliveryChange" : "sales.deliveryAdd")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        {open ? <DeliveryDialog order={order} onClose={() => setOpen(false)} /> : null}
      </Dialog>
    </>
  );
}
