"use client";

import * as React from "react";

import { PrintPdfButton } from "@/components/documents/print-pdf-button";
import { LocalDate } from "@/components/ui/local-date";
import { UnitQuantity } from "@/components/orders/unit-quantity";
import { QuantityDisplay } from "@/components/ui/quantity-display";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { useStatusLabel } from "@/components/orders/lifecycle-steps";
import { formatBusinessDateTime } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { usePackingSlipData, useShippingLabelData } from "@/lib/query/sales";
import type { PackingSlipData, ShippingLabelData } from "@/lib/api/schemas/sales";

/**
 * R5 (D-R5-8) — what goes on the packing slip and the shipping label, each with
 * a button that prints the backend's PDF of it. Only the fields
 * GET /sales-orders/{id}/packing-slip-data and /shipping-label-data return are
 * shown; a missing field reads "—". Nothing prints by itself.
 */

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-[3px] text-[13px]">
      <dt className="flex-none text-[var(--muted)]">{label}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}

const dash = (v: string | null | undefined) => (v && v.trim() ? v : "—");

function When({ iso }: { iso: string | null | undefined }) {
  const { locale } = useI18n();
  if (!iso) return <>—</>;
  const zoned = /(Z|[+-]\d{2}:?\d{2})$/.test(iso);
  return <span className="mono">{zoned ? formatBusinessDateTime(iso, locale) : <LocalDate iso={iso} isoInEnglish />}</span>;
}

/** UI pack 3c: our company as the sender, from today's company profile; says so when the profile is empty. */
function Sender({ party }: { party: { name: string | null; address: string | null; phone: string | null } | null | undefined }) {
  const t = useT();
  if (!party?.name) return <span className="text-[var(--muted)]">{t("ship.senderMissing")}</span>;
  return (
    <span className="flex flex-col">
      <span className="font-semibold">{party.name}</span>
      {party.address ? <span>{party.address}</span> : null}
      {party.phone ? <span className="mono">{party.phone}</span> : null}
    </span>
  );
}

function SlipDoc({ data, productName }: { data: PackingSlipData; productName: (id: number) => string }) {
  const t = useT();
  const statusLabel = useStatusLabel();
  return (
    <article aria-label={t("ship.packingSlip")} className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-3">
      <h3 className="wc-section-label mb-2">{t("ship.packingSlip")}</h3>
      <dl>
        <Field label={t("sales.colSoNumber")}>
          <span className="mono">{dash(data.so_number)}</span>
        </Field>
        <Field label={t("sales.colStatus")}>{statusLabel(data.status)}</Field>
        <Field label={t("sales.created")}>
          <When iso={data.created_at} />
        </Field>
        <Field label={t("sales.shipmentNumber")}>
          <span className="mono">{dash(data.shipment_number)}</span>
        </Field>
        <Field label={t("ship.shipFrom")}>
          <Sender party={data.sender} />
        </Field>
        <Field label={t("sales.customer")}>{dash(data.customer.name)}</Field>
        <Field label={t("ship.address")}>{dash(data.customer.address)}</Field>
        <Field label={t("ship.phone")}>
          <span className="mono">{dash(data.customer.phone)}</span>
        </Field>
        {data.customer.note ? <Field label={t("sales.shipToNote")}>{data.customer.note}</Field> : null}
      </dl>
      <h4 className="mt-3 text-[12px] font-semibold text-[var(--muted)]">{t("sales.items")}</h4>
      {data.items.length === 0 ? (
        <p className="text-[13px] text-[var(--muted)]">—</p>
      ) : (
        <ul className="divide-y divide-[var(--border)]">
          {data.items.map((it, i) => (
            <li key={`${it.product_id}-${i}`} className="flex items-baseline justify-between gap-3 py-[5px] text-[13px]">
              <span className="min-w-0">{productName(it.product_id)}</span>
              <span className="text-right">
                <UnitQuantity value={it.quantity} unit={it} className="font-semibold" />
              </span>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

function LabelDoc({ data }: { data: ShippingLabelData }) {
  const t = useT();
  const statusLabel = useStatusLabel();
  return (
    <article aria-label={t("ship.shippingLabel")} className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-3">
      <h3 className="wc-section-label mb-2">{t("ship.shippingLabel")}</h3>
      <div className="mb-2 rounded-[var(--r-sm)] border border-[var(--border)] p-2 text-[13px]" data-party="from">
        <div className="text-[12px] text-[var(--muted)]">{t("ship.shipFrom")}</div>
        <Sender party={data.ship_from} />
      </div>
      <div className="mb-2 rounded-[var(--r-sm)] bg-[var(--surface-sunken)] p-2 text-[13px]" data-party="to">
        <div className="text-[12px] text-[var(--muted)]">{t("ship.shipTo")}</div>
        <div className="font-semibold">{dash(data.ship_to.name)}</div>
        <div>{dash(data.ship_to.address)}</div>
        <div className="mono">{dash(data.ship_to.phone)}</div>
        {data.ship_to.note ? (
          <div className="mt-1 text-[12px]">
            {t("sales.shipToNote")}: {data.ship_to.note}
          </div>
        ) : null}
      </div>
      <dl>
        <Field label={t("sales.colSoNumber")}>
          <span className="mono">{dash(data.so_number)}</span>
        </Field>
        <Field label={t("sales.shipmentNumber")}>
          <span className="mono">{dash(data.shipment_number)}</span>
        </Field>
        <Field label={t("sales.colStatus")}>{statusLabel(data.status)}</Field>
        <Field label={t("sales.shippedAt")}>
          <When iso={data.shipped_at} />
        </Field>
        <Field label={t("orders.totalQuantity")}>
          <QuantityDisplay value={data.total_quantity} className="font-semibold" />
        </Field>
        <Field label={t("ship.orderBarcode")}>
          <span className="mono">{dash(data.order_barcode)}</span>
        </Field>
      </dl>
    </article>
  );
}

export function PrintPreview({
  orderId,
  enabled = true,
  productName,
}: {
  orderId: number;
  enabled?: boolean;
  /** resolves a product id to its name when the caller knows it; otherwise "Product #id" */
  productName?: (id: number) => string;
}) {
  const t = useT();
  const slip = usePackingSlipData(orderId, enabled);
  const label = useShippingLabelData(orderId, enabled);
  if (!enabled) return null;
  if (slip.isLoading || label.isLoading) return <LoadingState label={t("ship.loadingDocs")} />;
  if (slip.isError) return <ErrorState error={slip.error} onRetry={() => void slip.refetch()} compact />;
  if (label.isError) return <ErrorState error={label.error} onRetry={() => void label.refetch()} compact />;
  const name = productName ?? ((id: number) => t("receive.productFallback", { id }));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <PrintPdfButton path={`/api/bff/sales-orders/${orderId}/packing-slip/pdf`} label={t("ship.printSlip")} failed={t("ship.printFailed")} />
        <PrintPdfButton path={`/api/bff/sales-orders/${orderId}/shipping-label/pdf`} label={t("ship.printLabel")} failed={t("ship.printFailed")} />
      </div>
      <p className="text-[12px] text-[var(--muted)]">{t("ship.previewNote")}</p>
      {slip.data ? <SlipDoc data={slip.data} productName={name} /> : null}
      {label.data ? <LabelDoc data={label.data} /> : null}
    </div>
  );
}
