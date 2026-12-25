"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BookOpen, Ban, Loader2, MapPin, Package, PackageSearch, Pencil, Printer, Repeat2, Truck, Undo2 } from "lucide-react";
import { toast } from "sonner";

import { PanelHostProvider } from "@/components/document-page/doc-trail";
import { OrderPage, StatusCard, type MenuEntry } from "@/components/document-page/frame";
import { GoodsTable, type GoodsColumn } from "@/components/document-page/goods-table";
import { DocumentHistory } from "@/components/document-page/history";
import { linkedNumber } from "@/components/document-page/kinds";
import { LinkedButton, LinkedDocuments, LinkedPlace } from "@/components/document-page/linked-documents";
import type { Step } from "@/components/document-page/status-line";
import { AttachmentsSection } from "@/components/documents/attachments";
import { DocPreview, OnPage, previewLabel, previewVersion, type PreviewDoc } from "@/components/documents/doc-preview";
import { useFinanceDrawers } from "@/components/invoices/finance-drawers";
import { useStatusLabel } from "@/components/orders/status-label";
import { UnitQuantity } from "@/components/orders/unit-quantity";
import { useOrderCopy } from "@/components/orders/use-order-copy";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Banner, ErrorState, LoadingState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import { PrintPreview } from "@/components/work/print-preview";
import { isApiError } from "@/lib/api/errors";
import type { LinkedDocument } from "@/lib/api/schemas/document-trail";
import { SHIP_TO_EDITABLE_STATUSES, type SalesOrderDetail } from "@/lib/api/schemas/sales";
import { isAdmin, type Role } from "@/lib/auth/permissions";
import { compareDecimals, isZero, sumDecimals } from "@/lib/decimal";
import { followTrail, type TrailStop } from "@/lib/doc-trail";
import { formatDocDate, formatMoney } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { attentionMessage } from "@/lib/order-copy";
import { useDocumentTrail } from "@/lib/query/document-trail";
import { useCreateInvoiceFromOrder } from "@/lib/query/invoices";
import { useProductLookup, useSalesOrder, useUpdateShipTo } from "@/lib/query/sales";
import { Row, Section } from "./detail-parts";
import { canCancelSale, canReturn, nextSalesStep, type SalesStep } from "./next-step";
import { DeliveryButton, DetailsButton, OrderNotes, PromisedDate } from "./order-details";
import { PaymentSection } from "./order-payment";
import { ReturnDrawer } from "./return-form";
import { SalesDialogs, type SalesDialog } from "./sales-dialogs";
import { SalesOrderFormDrawer, type OrderSource } from "./sales-order-form";
import { channelLabelKey, ShipToDialog, ShipToSummary } from "./ship-to-fields";

/** The warehouse has three statuses for what the office sees as one step. */
const STEPS: readonly Step[] = [
  { key: "draft", statuses: ["DRAFT"], label: "status.DRAFT" },
  { key: "confirmed", statuses: ["CONFIRMED"], label: "status.CONFIRMED" },
  { key: "goods", statuses: ["PICKING", "PACKING", "READY_TO_SHIP"], label: "docPage.stepGoods" },
  { key: "shipped", statuses: ["SHIPPED"], label: "status.SHIPPED" },
  { key: "completed", statuses: ["COMPLETED"], label: "status.COMPLETED" },
];
const SENT = ["SHIPPED", "COMPLETED"];

/** `/sales/{id}`: a sales order on one page. */
export function SalesOrderPage({ id }: { id: number }) {
  const t = useT();
  const query = useSalesOrder(id);
  if (query.data) return <Loaded key={id} order={query.data} />;
  return (
    <div className="flex flex-col gap-4">
      <Link href="/sales" className="self-start text-[13px] font-medium text-[var(--accent)] underline-offset-2 hover:underline">
        {t("nav.sales")}
      </Link>
      {query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : <LoadingState label={t("docPage.loading")} />}
    </div>
  );
}

function Loaded({ order }: { order: SalesOrderDetail }) {
  const { t, locale } = useI18n();
  const { user } = useSession();
  const router = useRouter();
  const copy = useOrderCopy();
  const statusLabel = useStatusLabel();
  const role = user.role;
  const admin = isAdmin(role);
  const status = order.status.toUpperCase();
  const number = order.so_number ?? t("sales.soRef", { id: order.id });
  const stop: TrailStop = { kind: "SALES_ORDER", id: order.id, number };
  const customer = order.customer_name ?? (order.customer_id != null ? t("sales.customerRef", { id: order.customer_id }) : "—");

  const trail = useDocumentTrail("SALES_ORDER", order.id);
  const links = trail.data?.links ?? [];
  const history = trail.data?.history ?? [];
  const finance = useFinanceDrawers(stop);
  const createInvoice = useCreateInvoiceFromOrder();
  const [dialog, setDialog] = React.useState<SalesDialog | null>(null);
  const [panel, setPanel] = React.useState<"return" | "form" | null>(null);
  const [papers, setPapers] = React.useState(false);
  const [source, setSource] = React.useState<OrderSource | null>(null);

  const productIds = React.useMemo(() => order.items.map((i) => i.product_id), [order]);
  const lookup = useProductLookup(productIds).data ?? {};
  const productOf = (pid: number) => ({
    name: lookup[pid]?.product_name ?? t("receive.productFallback", { id: pid }),
    sku: lookup[pid]?.sku ?? "",
  });

  const openInvoice = (id: number) => {
    followTrail();
    finance.openInvoice(id);
  };
  const makeInvoice = () =>
    createInvoice.mutate(order.id, {
      onSuccess: (invoice) => {
        toast.success(invoice.invoice_created === false ? t("invoices.existsToast") : t("invoices.createdToast"));
        openInvoice(invoice.id);
      },
      onError: (error) => {
        const message = isApiError(error) ? error.userMessage : t("sales.somethingWrong");
        const requestId = isApiError(error) ? error.requestId : undefined;
        toast.error(t("invoices.createFailed"), { description: requestId ? `${message} · ${t("task.requestRef", { id: requestId })}` : message });
      },
    });
  const receivePayment = (invoice?: LinkedDocument) => {
    if (order.customer_id === null || !invoice) return;
    finance.openPayment({ customerId: order.customer_id, customerName: order.customer_name ?? null, invoiceId: invoice.id });
  };

  const next = nextSalesStep(status, links, role, order.sales_channel);
  const step: Record<SalesStep, { label: string; run?: () => void; href?: string }> = {
    confirm: { label: t("sales.confirmOrder"), run: () => setDialog("confirm") },
    shipNow: { label: t("sales.shipNow"), run: () => setDialog("shipNow") },
    pick: { label: t(status === "CONFIRMED" ? "docPage.startPick" : "docPage.goPick"), href: `/picking/${order.id}` },
    pack: { label: t("docPage.goPack"), href: `/packing/${order.id}` },
    ship: { label: t("sales.shipOrder"), run: () => setDialog("ship") },
    createInvoice: { label: t("invoices.createFromOrder"), run: makeInvoice },
    openInvoice: { label: t("docPage.openInvoice"), run: () => next.invoice && openInvoice(next.invoice.id) },
    receivePayment: { label: t("docPage.receivePayment"), run: () => receivePayment(next.invoice) },
    complete: { label: t("sales.completeOrder"), run: () => setDialog("complete") },
  };
  const button = (name: SalesStep, main: boolean) => {
    const { label, run, href } = step[name];
    const look = { variant: main ? ("primary" as const) : ("secondary" as const), className: "h-10" };
    return href ? (
      <Button key={name} asChild {...look}>
        <Link href={href}>{label}</Link>
      </Button>
    ) : (
      <Button key={name} {...look} onClick={run} disabled={name === "createInvoice" && createInvoice.isPending}>
        {name === "createInvoice" && createInvoice.isPending ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null}
        {label}
      </Button>
    );
  };

  const write = (mode: OrderSource["mode"]) => {
    setSource({ mode, order, productOf });
    setPanel("form");
  };
  const menu: MenuEntry[] = [
    ...(admin && status === "DRAFT" ? [{ label: t("sales.editDraft"), icon: Pencil, onSelect: () => write("edit") }] : []),
    ...(admin ? [{ label: t("sales.repeat"), icon: Repeat2, onSelect: () => write("repeat") }] : []),
    ...(canReturn(status) ? [{ label: t("sales.returnItems"), icon: Undo2, onSelect: () => setPanel("return") }] : []),
    // shipment and return movements carry the order's number (D-R5-6)
    ...(SENT.includes(status) && order.so_number
      ? [
          {
            label: t("docPage.viewMovements"),
            icon: BookOpen,
            onSelect: () => router.push(`/inventory/ledger?reference_number=${encodeURIComponent(order.so_number!)}`),
          },
        ]
      : []),
    ...(canCancelSale(status) ? [{ label: t("sales.cancelOrder"), icon: Ban, onSelect: () => setDialog("cancel"), danger: true }] : []),
  ];

  const due = order.payment?.amount_due;
  const differs = due !== undefined && compareDecimals(due, order.total_amount) !== 0;
  const papersReady = ["READY_TO_SHIP", ...SENT].includes(status);
  const about = next.invoice;

  return (
    <>
      <OnPage>
        <PanelHostProvider value={finance.host}>
          <OrderPage
            stop={stop}
            covered={finance.isOpen}
            kindLabel={t("sales.salesOrder")}
            badge={<StatusBadge status={status} />}
            party={customer}
            total={{ label: t(differs ? "docPage.totalWithVat" : "sales.totalAmount"), value: <MoneyDisplay value={due ?? order.total_amount} /> }}
            actions={<Papers links={links} />}
            linked={
              <LinkedDocuments links={links}>
                {status === "PICKING" ? (
                  <LinkedPlace href={`/picking/${order.id}`} icon={PackageSearch} label={t("docPage.pickJob")} state={statusLabel(status)} />
                ) : null}
                {status === "PACKING" ? (
                  <LinkedPlace href={`/packing/${order.id}`} icon={Package} label={t("docPage.packJob")} state={statusLabel(status)} />
                ) : null}
                {papersReady ? (
                  <LinkedButton
                    onClick={() => setPapers(true)}
                    icon={SENT.includes(status) ? Truck : Printer}
                    label={t("docPage.shipPapers")}
                    number={order.shipment_number ?? undefined}
                    state={t("docPage.shipPapersHint")}
                  />
                ) : null}
              </LinkedDocuments>
            }
            banner={
              <>
                {order.attention_reason ? <Banner tone="warning" title={copy(attentionMessage(order.attention_reason))} /> : null}
                {order.notes ? <OrderNotes notes={order.notes} /> : null}
              </>
            }
            status={
              <StatusCard
                steps={STEPS}
                status={status}
                history={history}
                label={t("orders.soLifecycle")}
                next={t(next.text, {
                  number: about ? linkedNumber(t, about) : "",
                  amount: about?.balance ? formatMoney(about.balance) : "",
                  due: about?.due_date ? formatDocDate(about.due_date, locale) : "—",
                })}
                // what comes next with the money depends on the documents: no button before they are known
                buttons={
                  admin && SENT.includes(status) && !trail.data ? null : (
                    <>
                      {next.other ? button(next.other, false) : null}
                      {next.main ? button(next.main, true) : null}
                    </>
                  )
                }
                menu={menu}
              />
            }
            history={<DocumentHistory kind="SALES_ORDER" id={order.id} />}
          >
            <Goods order={order} status={status} productOf={productOf} due={differs ? due : undefined} />
            <div className="grid grid-cols-1 items-start gap-4 @min-[720px]:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-4">
                <ShipToCard order={order} role={role} />
                <DetailsCard order={order} role={role} status={status} />
              </div>
              <div className="flex min-w-0 flex-col gap-4">
                <PaymentSection order={order} role={role} />
                {/* the slip, or the customer's own PO: finance files, so for admins */}
                {admin ? <AttachmentsSection type="SALES_ORDER" id={order.id} status={order.status} card /> : null}
              </div>
            </div>
          </OrderPage>
        </PanelHostProvider>
      </OnPage>

      {finance.drawers}
      <SalesDialogs id={order.id} soNumber={number} paid={order.payment?.paid?.amount} open={dialog} onOpen={setDialog} />
      {canReturn(status) ? <ReturnDrawer id={order.id} soNumber={order.so_number} open={panel === "return"} onOpenChange={(v) => setPanel(v ? "return" : null)} /> : null}
      {admin ? (
        <SalesOrderFormDrawer
          open={panel === "form"}
          onOpenChange={(v) => setPanel(v ? "form" : null)}
          source={source}
          onSaved={(saved) => {
            setPanel(null);
            if (saved.sales_order_id === order.id) return; // the draft on this page
            followTrail();
            router.push(`/sales/${saved.sales_order_id}`);
          }}
        />
      ) : null}
      <Dialog open={papers} onOpenChange={setPapers}>
        <DialogContent title={t("docPage.shipPapers")} description={t("docPage.shipPapersBody")} className="max-h-[calc(100dvh-2*var(--env-banner-h)-40px)] w-[min(860px,94vw)]">
          <PrintPreview orderId={order.id} enabled={papers} productName={(pid) => productOf(pid).name} />
        </DialogContent>
      </Dialog>
    </>
  );
}

/** A sales order has no PDF of its own: the button shows its invoices and its quotation (admin, as they are). */
function Papers({ links }: { links: readonly LinkedDocument[] }) {
  const t = useT();
  const docs = links.flatMap<PreviewDoc>((l) => {
    const version = previewVersion(l.status, l.amount);
    if (l.kind === "INVOICE") return [{ key: `inv-${l.id}`, label: previewLabel(t, "invoice", l.number), path: `/api/bff/invoices/${l.id}/pdf`, version }];
    if (l.kind === "QUOTATION") return [{ key: `qt-${l.id}`, label: previewLabel(t, "quotation", l.number), path: `/api/bff/quotations/${l.id}/pdf`, version }];
    return [];
  });
  return <DocPreview docs={docs.sort((a, b) => a.key.localeCompare(b.key))} />;
}

function Goods({
  order,
  status,
  productOf,
  due,
}: {
  order: SalesOrderDetail;
  status: string;
  productOf: (id: number) => { name: string; sku: string };
  /** what the customer pays, when that is not the sum of the lines */
  due?: string;
}) {
  const t = useT();
  const taken = (field: "picked_quantity" | "packed_quantity"): GoodsColumn["cell"] => (row) => {
    const item = order.items[row];
    const done = sumDecimals(item.fulfillment_allocations.map((a) => a[field]), 3);
    const state = compareDecimals(done, item.quantity) >= 0 ? "all" : compareDecimals(done, "0") > 0 ? "part" : "none";
    return { state, text: <UnitQuantity value={done} unit={item} /> };
  };
  // only while it is being picked and packed: before that nothing is, after it everything is
  const columns: GoodsColumn[] =
    status === "PICKING"
      ? [{ label: t("docPage.colPicked"), cell: taken("picked_quantity") }]
      : status === "PACKING" || status === "READY_TO_SHIP"
        ? [{ label: t("docPage.colPacked"), cell: taken("packed_quantity") }]
        : [];
  const reserved = order.items.some((i) => i.fulfillment_allocations.length > 0);
  // prices at the counter include VAT: the lines are more than the order's own total, which never does
  const inclusive = compareDecimals(sumDecimals(order.items.map((i) => i.total_price)), order.total_amount) > 0;
  return (
    <GoodsTable
      rows={order.items.map((item) => {
        const product = productOf(item.product_id);
        const lots = item.fulfillment_allocations.flatMap((a) => (a.batch_id === null ? [] : [a.lot_no ?? `#${a.batch_id}`]));
        return {
          id: item.id,
          name: product.name,
          under: (
            <>
              <span className="mono">{product.sku}</span>
              {lots.length > 0 ? <span> · {t("docPage.lots", { lots: [...new Set(lots)].join(", ") })}</span> : null}
              {item.discount_amount && !isZero(item.discount_amount) ? (
                <span>
                  {" · "}
                  {t("invoices.discount")} <MoneyDisplay value={item.discount_amount} />
                </span>
              ) : null}
            </>
          ),
          ordered: <UnitQuantity value={item.quantity} unit={item} />,
          price: <MoneyDisplay value={item.unit_price} />,
          total: <MoneyDisplay value={item.total_price} />,
        };
      })}
      columns={columns}
      foot={
        due === undefined
          ? [{ label: t("docPage.total"), value: <MoneyDisplay value={order.total_amount} /> }]
          : [
              { label: t(inclusive ? "docPage.beforeVat" : "docPage.goodsTotal"), value: <MoneyDisplay value={order.total_amount} /> },
              { label: t("docPage.totalWithVat"), value: <MoneyDisplay value={due} /> },
            ]
      }
      note={!reserved && status === "DRAFT" ? t("sales.noAllocation") : undefined}
    />
  );
}

/** C1: who and where the order ships, with the courier; an admin can change the address until it ships. */
function ShipToCard({ order, role }: { order: SalesOrderDetail; role: Role }) {
  const t = useT();
  const save = useUpdateShipTo();
  const [editing, setEditing] = React.useState(false);
  const editable = isAdmin(role) && (SHIP_TO_EDITABLE_STATUSES as readonly string[]).includes(order.status.toUpperCase());
  return (
    <Section
      title={t("sales.shipTo")}
      action={
        editable ? (
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
            <MapPin aria-hidden className="h-4 w-4" />
            {t("sales.shipToEdit")}
          </Button>
        ) : null
      }
    >
      <div className="pb-2">
        <ShipToSummary shipTo={order.ship_to} />
      </div>
      {order.shipment_number ? (
        <Row label={t("sales.shipmentNumber")}>
          <span className="mono">{order.shipment_number}</span>
        </Row>
      ) : null}
      {order.carrier ? <Row label={t("sales.carrier")}>{order.carrier}</Row> : null}
      {order.tracking_number ? (
        <Row label={t("sales.trackingNumber")}>
          <span className="mono select-all">{order.tracking_number}</span>
        </Row>
      ) : null}
      <div className="flex justify-end empty:hidden">
        <DeliveryButton order={order} />
      </div>
      <Dialog open={editing} onOpenChange={setEditing}>
        {editing ? <ShipToDialog orderId={order.id} shipTo={order.ship_to} save={save} onClose={() => setEditing(false)} /> : null}
      </Dialog>
    </Section>
  );
}

function DetailsCard({ order, role, status }: { order: SalesOrderDetail; role: Role; status: string }) {
  const t = useT();
  return (
    <Section title={t("docPage.details")} action={<DetailsButton order={order} role={role} />}>
      <Row label={t("sales.channel")}>{t(channelLabelKey(order.sales_channel))}</Row>
      <Row label={t("sales.customerReference")}>
        {order.customer_reference ? <span className="mono">{order.customer_reference}</span> : <span className="text-[var(--faint)]">—</span>}
      </Row>
      <Row label={t("sales.promisedDate")}>
        {order.promised_date ? <PromisedDate iso={order.promised_date} status={status} /> : <span className="text-[var(--faint)]">—</span>}
      </Row>
      {order.fulfillment_holder?.username ? <Row label={t("sales.workedOnBy")}>{order.fulfillment_holder.username}</Row> : null}
    </Section>
  );
}
