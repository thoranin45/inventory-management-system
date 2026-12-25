"use client";

import * as React from "react";
import Link from "next/link";
import { BookOpen, MapPin, Pencil, Repeat2, TriangleAlert } from "lucide-react";

import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { LocalDate } from "@/components/ui/local-date";
import { MoneyDisplay, QuantityDisplay } from "@/components/ui/quantity-display";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { UnitQuantity } from "@/components/orders/unit-quantity";
import { useOrderCopy } from "@/components/orders/use-order-copy";
import { formatBusinessDateTime, formatStoredWallClock } from "@/lib/format";
import { isAdmin, type Role } from "@/lib/auth/permissions";
import { useI18n, useT } from "@/lib/i18n/client";
import { attentionMessage } from "@/lib/order-copy";
import { useProductLookup, useSalesOrder, useUpdateShipTo } from "@/lib/query/sales";
import { SHIP_TO_EDITABLE_STATUSES, type SalesMutationResult, type SalesOrderDetail, type SalesOrderRow } from "@/lib/api/schemas/sales";
import { isZero, sumDecimals } from "@/lib/decimal";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Row, Section } from "./detail-parts";
import { DeliveryButton, DetailsButton, OrderNotes, PromisedDate } from "./order-details";
import { PaymentSection } from "./order-payment";
import type { OrderSource } from "./sales-order-form";
import { channelLabelKey, ShipToDialog, ShipToSummary } from "./ship-to-fields";
import { SalesLifecycle } from "./sales-lifecycle";
import { SalesActions } from "./sales-actions";
import { SalesDocuments } from "./sales-documents";
import { DocPreview, previewLabel, previewVersion, type PreviewDoc } from "@/components/documents/doc-preview";
import { useInvoices } from "@/lib/query/invoices";
import { useQuotations } from "@/lib/query/quotations";

/** A backend timestamp: Bangkok business time when it carries a zone, the stored wall-clock otherwise. */
function When({ iso }: { iso: string | null | undefined }) {
  const { locale } = useI18n();
  if (!iso) return <span className="mono">—</span>;
  const zoned = /(Z|[+-]\d{2}:?\d{2})$/.test(iso);
  return <span className="mono">{zoned ? formatBusinessDateTime(iso, locale) : formatStoredWallClock(iso, locale)}</span>;
}

function AttentionBanner({ reason }: { reason: string }) {
  const copy = useOrderCopy();
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-[var(--r-md)] border border-[color-mix(in_srgb,var(--warning)_38%,transparent)] bg-[var(--warning-subtle)] p-3 text-[13px] text-[var(--foreground)]"
    >
      <TriangleAlert aria-hidden className="h-4 w-4 flex-none text-[var(--warning)]" />
      <span>{copy(attentionMessage(reason))}</span>
    </div>
  );
}

/** Order lines with their allocations and fulfilment progress (backend figures only). */
function Lines({ detail, name }: { detail: SalesOrderDetail; name: (productId: number) => { name: string; sku: string } }) {
  const t = useT();
  return (
    <ul className="divide-y divide-[var(--border)]">
      {detail.items.map((it) => {
        const p = name(it.product_id);
        return (
          <li key={it.id} className="flex flex-col gap-1 py-[9px] text-[13px]">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <span className="min-w-0 font-medium">{p.name}</span>
              <span className="mono text-[12px] text-[var(--muted)]">{p.sku}</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[var(--muted)]">
              <span>
                {t("sales.qtyShort")} <UnitQuantity value={it.quantity} unit={it} className="font-medium text-[var(--foreground)]" />
              </span>
              <span>
                @ <MoneyDisplay value={it.unit_price} className="font-medium text-[var(--foreground)]" />
              </span>
              {it.discount_amount && !isZero(it.discount_amount) ? (
                <span>
                  {t("invoices.discount")} <MoneyDisplay value={it.discount_amount} className="font-medium text-[var(--foreground)]" />
                </span>
              ) : null}
              <span>
                = <MoneyDisplay value={it.total_price} className="font-medium text-[var(--foreground)]" />
              </span>
            </div>
            {it.fulfillment_allocations.map((a) => (
              <div key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[var(--r-sm)] bg-[var(--surface-sunken)] px-2 py-1 text-[12px] text-[var(--muted)]">
                <span className="mono">{a.batch_id != null ? t("sales.batchRef", { id: a.lot_no ?? `#${a.batch_id}` }) : t("task.trackNone")}</span>
                <span className="ml-auto flex flex-wrap items-center gap-3">
                  <span>
                    {t("sales.allocShort")} <QuantityDisplay value={a.quantity} className="font-medium text-[var(--foreground)]" />
                  </span>
                  <span>
                    {t("sales.pickedShort")} <QuantityDisplay value={a.picked_quantity} className="font-medium text-[var(--foreground)]" />
                  </span>
                  <span>
                    {t("sales.packedShort")} <QuantityDisplay value={a.packed_quantity} className="font-medium text-[var(--foreground)]" />
                  </span>
                </span>
              </div>
            ))}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * UI pack 3c (board 20): a sales order has no PDF of its own, so its drawer
 * previews the invoices and the quotation made for it, if any (Admin only,
 * as those documents are).
 */
function LinkedDocumentsPreview({ orderId }: { orderId: number }) {
  const t = useT();
  const invoices = useInvoices({ sales_order_id: orderId, page: 1, page_size: 5 });
  const quotations = useQuotations({ sales_order_id: orderId, page: 1, page_size: 5 });
  const docs: PreviewDoc[] = [
    ...(invoices.data?.items ?? []).map((inv) => ({
      key: `inv-${inv.id}`,
      label: previewLabel(t, "invoice", inv.invoice_number),
      path: `/api/bff/invoices/${inv.id}/pdf`,
      version: previewVersion(inv.status, inv.updated_at),
    })),
    ...(quotations.data?.items ?? []).map((q) => ({
      key: `qt-${q.id}`,
      label: previewLabel(t, "quotation", q.quotation_number),
      path: `/api/bff/quotations/${q.id}/pdf`,
      version: previewVersion(q.status, q.updated_at),
    })),
  ];
  return <DocPreview docs={docs} />;
}

/** C1: who and where the order ships; an admin can change it until it ships. */
function ShipToSection({ detail, role }: { detail: SalesOrderDetail; role: Role }) {
  const t = useT();
  const save = useUpdateShipTo();
  const [editing, setEditing] = React.useState(false);
  const editable =
    isAdmin(role) && (SHIP_TO_EDITABLE_STATUSES as readonly string[]).includes(detail.status.toUpperCase());
  return (
    <Section title={t("sales.shipTo")}>
      <div className="flex items-start justify-between gap-3 py-[9px]">
        <ShipToSummary shipTo={detail.ship_to} />
        {editable ? (
          <Button size="sm" variant="ghost" className="flex-none" onClick={() => setEditing(true)}>
            <MapPin aria-hidden className="h-4 w-4" />
            {t("sales.shipToEdit")}
          </Button>
        ) : null}
      </div>
      <Dialog open={editing} onOpenChange={setEditing}>
        {editing ? <ShipToDialog orderId={detail.id} shipTo={detail.ship_to} save={save} onClose={() => setEditing(false)} /> : null}
      </Dialog>
    </Section>
  );
}

function SalesDetailBody({
  row,
  role,
  onDone,
  onWrite,
}: {
  row: SalesOrderRow;
  role: Role;
  onDone: () => void;
  onWrite?: (source: OrderSource) => void;
}) {
  const t = useT();
  const q = useSalesOrder(row.id);
  const detail = q.data;
  const status = detail?.status ?? row.status;
  const upper = status.toUpperCase();
  const soNumber = detail?.so_number ?? row.so_number;
  const customerName = detail?.customer_name ?? row.customer_name ?? (row.customer_id != null ? t("sales.customerRef", { id: row.customer_id }) : "—");

  const productIds = React.useMemo(() => detail?.items.map((i) => i.product_id) ?? [], [detail]);
  const lookup = useProductLookup(productIds).data ?? {};
  const name = (pid: number) => ({
    name: lookup[pid]?.product_name ?? t("receive.productFallback", { id: pid }),
    sku: lookup[pid]?.sku ?? "",
  });
  const allocated = detail?.items.some((it) => it.fulfillment_allocations.length > 0) ?? false;

  return (
    <div className="wc-detail flex flex-col gap-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="mono text-[16px] font-semibold">{soNumber ?? t("sales.soRef", { id: row.id })}</div>
          <div className="text-[13px] text-[var(--muted)]">{customerName}</div>
        </div>
        <StatusBadge status={upper} />
      </div>

      {row.attention_reason ? <AttentionBanner reason={row.attention_reason} /> : null}
      {detail?.notes ? <OrderNotes notes={detail.notes} /> : null}

      <Section title={t("sales.lifecycle")}>
        <div className="py-3">
          <SalesLifecycle status={status} attentionReason={row.attention_reason} />
        </div>
      </Section>

      <Section title={t("sales.summary")}>
        <Row label={t("sales.customer")}>{customerName}</Row>
        <Row label={t("sales.channel")}>{t(channelLabelKey(detail?.sales_channel ?? row.sales_channel))}</Row>
        {detail?.customer_reference ? (
          <Row label={t("sales.customerReference")}>
            <span className="mono">{detail.customer_reference}</span>
          </Row>
        ) : null}
        {detail?.promised_date ? (
          <Row label={t("sales.promisedDate")}>
            <PromisedDate iso={detail.promised_date} status={upper} />
          </Row>
        ) : null}
        <Row label={t("sales.created")}>
          <span className="mono">
            <LocalDate iso={detail?.created_at ?? row.created_at} isoInEnglish />
          </span>
        </Row>
        <Row label={t("sales.lastActivity")}>
          <span className="mono">
            <LocalDate iso={row.last_activity_at} isoInEnglish />
          </span>
        </Row>
        <Row label={t("sales.items")}>{detail?.items.length ?? row.item_count}</Row>
        <Row label={t("sales.totalQuantity")}>
          <QuantityDisplay value={detail ? sumDecimals(detail.items.map((i) => i.quantity)) : row.total_quantity} />
        </Row>
        <Row label={t("sales.totalAmount")}>
          <MoneyDisplay value={detail?.total_amount ?? row.total_amount} />
        </Row>
        {detail ? (
          <div className="flex justify-end empty:hidden">
            <DetailsButton order={detail} role={role} />
          </div>
        ) : null}
      </Section>

      {q.isLoading ? (
        <LoadingState label={t("sales.loadingLines")} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} compact />
      ) : detail ? (
        <>
          <Section title={t("sales.items")}>
            <Lines detail={detail} name={name} />
            {!allocated ? <p className="pb-3 text-[12px] text-[var(--muted)]">{t("sales.noAllocation")}</p> : null}
          </Section>

          <ShipToSection detail={detail} role={role} />

          <PaymentSection order={detail} role={role} />

          {/* D-R5-7: supported timestamps only — the backend gives user ids, not names */}
          <Section title={t("sales.fulfillment")}>
            {detail.fulfillment_holder?.username ? (
              <Row label={t("sales.workedOnBy")}>{detail.fulfillment_holder.username}</Row>
            ) : null}
            <Row label={t("sales.pickedAt")}>
              <When iso={detail.picked_at} />
            </Row>
            <Row label={t("sales.packedAt")}>
              <When iso={detail.packed_at} />
            </Row>
            <Row label={t("sales.shippedAt")}>
              <When iso={detail.shipped_at} />
            </Row>
            <Row label={t("sales.shipmentNumber")}>
              <span className="mono">{detail.shipment_number ?? "—"}</span>
            </Row>
            {detail.carrier ? <Row label={t("sales.carrier")}>{detail.carrier}</Row> : null}
            {detail.tracking_number ? (
              <Row label={t("sales.trackingNumber")}>
                <span className="mono select-all">{detail.tracking_number}</span>
              </Row>
            ) : null}
            <div className="flex justify-end empty:hidden">
              <DeliveryButton order={detail} />
            </div>
          </Section>

          {/* D-R5-6: shipment and return movements carry reference_number = SO number (verified) */}
          {(upper === "SHIPPED" || upper === "COMPLETED") && soNumber ? (
            <Link
              href={`/inventory/ledger?reference_number=${encodeURIComponent(soNumber)}`}
              className="inline-flex min-h-11 items-center gap-2 self-start text-[13px] font-medium text-[var(--accent)] underline-offset-2 hover:underline"
            >
              <BookOpen aria-hidden className="h-4 w-4" />
              {t("sales.viewMovements")}
            </Link>
          ) : null}

          {["READY_TO_SHIP", "SHIPPED", "COMPLETED"].includes(upper) ? (
            <Section title={t("sales.documents")}>
              <div className="py-3">
                <SalesDocuments orderId={row.id} status={upper} canInvoice={isAdmin(role)} productName={(id) => name(id).name} />
              </div>
            </Section>
          ) : null}
        </>
      ) : null}

      <div className="mt-1 flex flex-col gap-2 min-[768px]:flex-row min-[768px]:flex-wrap min-[768px]:items-center border-t border-[var(--border)] pb-[env(safe-area-inset-bottom)] pt-3">
        <SalesActions id={row.id} status={status} soNumber={soNumber} role={role} paid={detail?.payment?.paid?.amount} onDone={onDone} />
        {isAdmin(role) && detail && onWrite ? (
          <>
            {upper === "DRAFT" ? (
              <Button variant="secondary" onClick={() => onWrite({ mode: "edit", order: detail, productOf: name })}>
                <Pencil aria-hidden className="h-4 w-4" />
                {t("sales.editDraft")}
              </Button>
            ) : null}
            <Button variant="secondary" onClick={() => onWrite({ mode: "repeat", order: detail, productOf: name })}>
              <Repeat2 aria-hidden className="h-4 w-4" />
              {t("sales.repeat")}
            </Button>
          </>
        ) : null}
        {isAdmin(role) ? <LinkedDocumentsPreview orderId={row.id} /> : null}
      </div>
    </div>
  );
}

/** A row for an order that is in no list yet, so its drawer opens at once; the drawer reads the rest itself. */
export function rowToOpen(order: Pick<SalesMutationResult, "sales_order_id" | "so_number" | "status" | "total_amount">): SalesOrderRow {
  return {
    id: order.sales_order_id,
    so_number: order.so_number,
    customer_id: null,
    customer_name: null,
    status: order.status,
    sales_channel: "DIRECT",
    item_count: 0,
    total_quantity: "0",
    total_amount: order.total_amount ?? "0",
    created_at: new Date().toISOString(),
    last_activity_at: null,
    picked_pct: 0,
    packed_pct: 0,
    attention_reason: null,
  };
}

export function SalesDetailDrawer({
  row,
  open,
  onOpenChange,
  role,
  onWrite,
}: {
  row: SalesOrderRow | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  role: Role;
  /** open the order form for this draft, or for the same order once more */
  onWrite?: (source: OrderSource) => void;
}) {
  const t = useT();
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent title={row ? (row.so_number ?? t("sales.soRef", { id: row.id })) : t("sales.salesOrder")}>
        {row ? <SalesDetailBody row={row} role={role} onDone={() => onOpenChange(false)} onWrite={onWrite} /> : <EmptyState message={t("sales.noneSelected")} />}
      </DrawerContent>
    </Drawer>
  );
}
