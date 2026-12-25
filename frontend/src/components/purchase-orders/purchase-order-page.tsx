"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Ban, BookOpen, PackageCheck } from "lucide-react";

import { PanelHostProvider } from "@/components/document-page/doc-trail";
import { OrderPage, StatusCard, type MenuEntry } from "@/components/document-page/frame";
import { GoodsTable, type GoodsColumn } from "@/components/document-page/goods-table";
import { DocumentHistory } from "@/components/document-page/history";
import { linkedNumber } from "@/components/document-page/kinds";
import { LinkedDocuments, LinkedPlace } from "@/components/document-page/linked-documents";
import type { Step } from "@/components/document-page/status-line";
import { DocPreview, OnPage, previewLabel, previewVersion } from "@/components/documents/doc-preview";
import { EmailDocumentButton } from "@/components/integrations/document-email";
import { UnitQuantity } from "@/components/orders/unit-quantity";
import { usePayablesDrawers } from "@/components/payables/payables-drawers";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import { canEmail } from "@/lib/api/schemas/integrations";
import type { PurchaseOrderDetail } from "@/lib/api/schemas/purchase-orders";
import { isAdmin } from "@/lib/auth/permissions";
import { compareDecimals, sumDecimals } from "@/lib/decimal";
import { followTrail, type TrailStop } from "@/lib/doc-trail";
import { formatProgressPercent } from "@/lib/format-percent";
import { formatDocDate, formatMoney } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { useDocumentTrail } from "@/lib/query/document-trail";
import { usePurchaseOrder } from "@/lib/query/purchase-orders";
import { useProductLookup } from "@/lib/query/sales";
import { canCancelPurchase, nextPurchaseStep, type PurchaseStep } from "./next-step";
import { PurchaseDialogs, type PurchaseDialog } from "./po-dialogs";

const STEPS: readonly Step[] = [
  { key: "draft", statuses: ["DRAFT"], label: "status.DRAFT" },
  { key: "confirmed", statuses: ["CONFIRMED"], label: "status.CONFIRMED" },
  { key: "part", statuses: ["PARTIALLY_RECEIVED"], label: "status.PARTIALLY_RECEIVED" },
  { key: "received", statuses: ["RECEIVED"], label: "status.RECEIVED" },
];
const RECEIVING = ["CONFIRMED", "PARTIALLY_RECEIVED"];

/** `/purchase-orders/{id}`: a purchase order on one page. */
export function PurchaseOrderPage({ id }: { id: number }) {
  const t = useT();
  const query = usePurchaseOrder(id);
  if (query.data) return <Loaded key={id} order={query.data} />;
  return (
    <div className="flex flex-col gap-4">
      <Link href="/purchase-orders" className="self-start text-[13px] font-medium text-[var(--accent)] underline-offset-2 hover:underline">
        {t("nav.purchaseOrders")}
      </Link>
      {query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : <LoadingState label={t("docPage.loading")} />}
    </div>
  );
}

function Loaded({ order }: { order: PurchaseOrderDetail }) {
  const { t, locale } = useI18n();
  const { user } = useSession();
  const router = useRouter();
  const role = user.role;
  const admin = isAdmin(role);
  const status = order.status.toUpperCase();
  const number = order.po_number ?? t("po.poRef", { id: order.id });
  const stop: TrailStop = { kind: "PURCHASE_ORDER", id: order.id, number };
  const supplier = order.supplier_name ?? (order.supplier_id != null ? t("po.supplierRef", { id: order.supplier_id }) : "—");

  const trail = useDocumentTrail("PURCHASE_ORDER", order.id);
  const links = trail.data?.links ?? [];
  const history = trail.data?.history ?? [];
  const payables = usePayablesDrawers(stop);
  const [dialog, setDialog] = React.useState<PurchaseDialog | null>(null);

  const next = nextPurchaseStep(status, links, role);
  const about = next.invoice;
  const step: Record<PurchaseStep, { label: string; run?: () => void; href?: string }> = {
    confirm: { label: t("sales.confirmOrder"), run: () => setDialog("confirm") },
    receive: { label: t("docPage.receiveGoods"), href: `/purchase-orders/${order.id}/receive` },
    recordBill: {
      label: t("docPage.recordBill"),
      run: () =>
        order.supplier_id !== null &&
        payables.openBillForm(null, { supplierId: order.supplier_id, supplierName: order.supplier_name ?? null, purchaseOrderId: order.id }),
    },
    openBill: {
      label: t("docPage.openBill"),
      run: () => {
        if (!about) return;
        followTrail();
        payables.openBill(about.id);
      },
    },
    pay: {
      label: t("docPage.payBill"),
      run: () =>
        about &&
        order.supplier_id !== null &&
        payables.openPay({ supplierId: order.supplier_id, supplierName: order.supplier_name ?? null, billId: about.id }),
    },
  };
  const button = (name: PurchaseStep, main: boolean) => {
    const { label, run, href } = step[name];
    const look = { variant: main ? ("primary" as const) : ("secondary" as const), className: "h-10" };
    return href ? (
      <Button asChild {...look}>
        <Link href={href}>{label}</Link>
      </Button>
    ) : (
      <Button {...look} onClick={run}>
        {label}
      </Button>
    );
  };

  const menu: MenuEntry[] = [
    // receipts carry the order's number
    ...(["PARTIALLY_RECEIVED", "RECEIVED"].includes(status) && order.po_number
      ? [
          {
            label: t("docPage.viewMovements"),
            icon: BookOpen,
            onSelect: () => router.push(`/inventory/ledger?reference_number=${encodeURIComponent(order.po_number!)}`),
          },
        ]
      : []),
    ...(admin && canCancelPurchase(status) ? [{ label: t("sales.cancelOrder"), icon: Ban, onSelect: () => setDialog("cancel"), danger: true }] : []),
  ];

  const ordered = sumDecimals(order.items.map((i) => i.quantity), 3);
  const received = sumDecimals(order.items.map((i) => i.received_quantity), 3);
  const share = compareDecimals(ordered, "0") > 0 ? (Number(received) / Number(ordered)) * 100 : 0;

  return (
    <>
      <OnPage>
        <PanelHostProvider value={payables.host}>
          <OrderPage
            stop={stop}
            covered={payables.isOpen}
            kindLabel={t("po.purchaseOrder")}
            badge={<StatusBadge status={status} />}
            party={supplier}
            total={{ label: t("po.total"), value: <MoneyDisplay value={order.total_amount} /> }}
            actions={
              <>
                <DocPreview
                  docs={[
                    {
                      key: `po-${order.id}`,
                      label: previewLabel(t, "purchaseOrder", order.po_number),
                      path: `/api/bff/purchase-orders/${order.id}/pdf`,
                      version: previewVersion(status),
                    },
                  ]}
                />
                {admin && canEmail("purchase_order", status) ? <EmailDocumentButton kind="purchase_order" docId={order.id} /> : null}
              </>
            }
            linked={
              <LinkedDocuments links={links}>
                {RECEIVING.includes(status) ? (
                  <LinkedPlace
                    href={`/purchase-orders/${order.id}/receive`}
                    icon={PackageCheck}
                    label={t("docPage.receiveJob")}
                    state={t("docPage.receivedShare", { pct: formatProgressPercent(share, false) })}
                  />
                ) : null}
              </LinkedDocuments>
            }
            status={
              <StatusCard
                steps={STEPS}
                status={status}
                history={history}
                label={t("orders.poLifecycle")}
                next={t(next.text, {
                  number: about ? linkedNumber(t, about) : "",
                  amount: about?.balance ? formatMoney(about.balance) : "",
                  due: about?.due_date ? formatDocDate(about.due_date, locale) : "—",
                })}
                // the bill comes next, or its payment: no button before the documents are known
                buttons={
                  <>
                    {next.other && trail.data ? button(next.other, false) : null}
                    {next.main && (trail.data || !admin || status !== "RECEIVED") ? button(next.main, true) : null}
                  </>
                }
                menu={menu}
              />
            }
            history={<DocumentHistory kind="PURCHASE_ORDER" id={order.id} />}
          >
            <Goods order={order} status={status} />
          </OrderPage>
        </PanelHostProvider>
      </OnPage>
      {payables.drawers}
      <PurchaseDialogs id={order.id} poNumber={number} open={dialog} onOpen={setDialog} />
    </>
  );
}

function Goods({ order, status }: { order: PurchaseOrderDetail; status: string }) {
  const t = useT();
  const productIds = React.useMemo(() => order.items.map((i) => i.product_id), [order]);
  const lookup = useProductLookup(productIds).data ?? {};
  const columns: GoodsColumn[] =
    status === "DRAFT" || status === "CANCELLED"
      ? []
      : [
          {
            label: t("docPage.colReceived"),
            cell: (row) => {
              const item = order.items[row];
              const state = compareDecimals(item.remaining_quantity, "0") <= 0 ? "all" : compareDecimals(item.received_quantity, "0") > 0 ? "part" : "none";
              return {
                state,
                text: (
                  <>
                    <UnitQuantity value={item.received_quantity} unit={item} />
                    {state === "part" ? (
                      <div className="text-[12px] font-normal text-[var(--muted)]">
                        {t("docPage.stillToCome")} <UnitQuantity value={item.remaining_quantity} unit={item} />
                      </div>
                    ) : null}
                  </>
                ),
              };
            },
          },
        ];
  return (
    <GoodsTable
      rows={order.items.map((item) => {
        const product = lookup[item.product_id];
        return {
          id: item.id,
          name: product?.product_name ?? t("receive.productFallback", { id: item.product_id }),
          under: (
            <>
              <span className="mono">{product?.sku}</span>
              {/* what the receiving page will ask for */}
              {product?.track_batch ? <span> · {t(product.track_expiry ? "po.trackBatchExpiry" : "po.trackBatch")}</span> : null}
            </>
          ),
          ordered: <UnitQuantity value={item.quantity} unit={item} />,
          price: <MoneyDisplay value={item.unit_price} />,
          total: <MoneyDisplay value={item.total_price} />,
        };
      })}
      columns={columns}
      foot={[{ label: t("docPage.total"), value: <MoneyDisplay value={order.total_amount} /> }]}
    />
  );
}
