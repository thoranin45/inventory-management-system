"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Ban, BookOpen, PackageCheck } from "lucide-react";

import { SheetPage, useSteps, type StepWords } from "@/components/document-page/finance-page";
import { OpenDocument, StepButtons, type MenuEntry, type StepAction } from "@/components/document-page/frame";
import { GoodsTable, type GoodsColumn } from "@/components/document-page/goods-table";
import { madeOn } from "@/components/document-page/history";
import { LinkedPlace } from "@/components/document-page/linked-documents";
import { Notes, Sections } from "@/components/document-page/parts";
import type { Step } from "@/components/document-page/status-line";
import { errorText } from "@/components/invoices/doc-parts";
import { UnitQuantity } from "@/components/orders/unit-quantity";
import { ExpiryBadge } from "@/components/ui/expiry-badge";
import { QuantityDisplay } from "@/components/ui/quantity-display";
import { Banner } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import { isApiError } from "@/lib/api/errors";
import { RECEIVABLE_TRANSFER_STATUSES, type TransferDetail } from "@/lib/api/schemas/transfers";
import { compareDecimals, subtractDecimals, sumDecimals } from "@/lib/decimal";
import { businessDayAndTime, formatDocDate } from "@/lib/format";
import { formatProgressPercent } from "@/lib/format-percent";
import { useI18n } from "@/lib/i18n/client";
import { useDocumentTrail } from "@/lib/query/document-trail";
import { useProductLookup } from "@/lib/query/sales";
import { useBatchExpiryMap, useCancelTransfer, useDispatchTransfer, useTransfer, useWarehouseNames } from "@/lib/query/transfers";
import { transferErrorText } from "@/lib/transfer-copy";
import { nextTransferStep, type TransferStep } from "./next-step";

const STEPS: readonly Step[] = [
  { key: "draft", statuses: ["DRAFT"], label: "status.DRAFT" },
  { key: "transit", statuses: ["IN_TRANSIT"], label: "status.IN_TRANSIT" },
  { key: "part", statuses: ["PARTIALLY_RECEIVED"], label: "status.PARTIALLY_RECEIVED" },
  { key: "completed", statuses: ["COMPLETED"], label: "status.COMPLETED" },
];

const WORDS: Record<"dispatch" | "cancel", StepWords> = {
  dispatch: { title: "transfers.dispatchTitle", body: "transfers.dispatchBody", button: "transfers.dispatchAll", done: "transfers.dispatchedToast" },
  cancel: { title: "transfers.cancelTitle", body: "transfers.cancelBody", button: "transfers.cancelTransfer", done: "transfers.cancelledToast", danger: true },
};

/** `/transfers/{id}`: a transfer between warehouses on one page. */
export function TransferPage({ id }: { id: number }) {
  return (
    <OpenDocument kind="TRANSFER" id={id} query={useTransfer(id)}>
      {(transfer) => <Loaded transfer={transfer} />}
    </OpenDocument>
  );
}

function Loaded({ transfer }: { transfer: TransferDetail }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const { id, items, transfer_number: number, legacy_completed: legacy } = transfer;
  const status = transfer.status.toUpperCase();
  const history = useDocumentTrail("TRANSFER", id).data?.history ?? [];
  const receivable = (RECEIVABLE_TRANSFER_STATUSES as readonly string[]).includes(status);
  const moved = !legacy && status !== "DRAFT" && status !== "CANCELLED";

  const names = useWarehouseNames().data ?? {};
  const warehouse = (warehouseId: number) => names[warehouseId] ?? t("reports.warehouseFallback", { id: warehouseId });
  const destination = warehouse(transfer.destination_warehouse_id);

  const productIds = React.useMemo(() => items.map((i) => i.product_id), [items]);
  const products = useProductLookup(productIds).data ?? {};
  const { map: lots } = useBatchExpiryMap(productIds);

  const dispatch = useDispatchTransfer();
  const cancel = useCancelTransfer();
  const { ask, question } = useSteps({
    words: WORDS,
    failed: { dispatch: "transfers.dispatchFailed", cancel: "transfers.cancelFailed" },
    reference: number,
    explain: (error) => ({
      ...errorText(error, t("common.somethingWrong")),
      ...(isApiError(error) ? { message: transferErrorText(t, error.message, error.userMessage) } : null),
    }),
    run: async (step) => {
      await (step === "dispatch" ? dispatch : cancel).mutateAsync(id);
      return { number };
    },
  });

  const next = nextTransferStep(transfer);
  const actions: Record<TransferStep, StepAction> = {
    dispatch: { label: t("transfers.dispatch"), run: () => ask("dispatch") },
    receive: { label: t("docPage.receiveGoods"), href: `/transfers/${id}/receive` },
  };
  const menu: MenuEntry[] =
    legacy || moved
      ? [
          {
            // its movements carry its number
            label: t("docPage.viewMovements"),
            icon: BookOpen,
            onSelect: () => router.push(`/inventory/ledger?reference_number=${encodeURIComponent(number)}`),
          },
        ]
      : [];
  const danger: MenuEntry[] =
    status === "DRAFT" && !legacy ? [{ label: t("transfers.cancelTransfer"), icon: Ban, onSelect: () => ask("cancel"), danger: true }] : [];

  const total = sumDecimals(items.map((i) => i.quantity), 3);
  const received = sumDecimals(items.map((i) => i.received_quantity ?? "0"), 3);
  const share = compareDecimals(total, "0") > 0 ? (Number(received) / Number(total)) * 100 : 0;
  const expired = receivable && items.some((i) => i.batch_id !== null && lots[i.batch_id]?.is_expired);
  const day = (at: string | null) => (at ? formatDocDate(businessDayAndTime(at)?.day ?? at.slice(0, 10), locale) : null);

  const columns: GoodsColumn[] = moved
    ? [
        {
          label: t("docPage.colReceived"),
          cell: (row) => {
            const item = items[row];
            const got = item.received_quantity ?? "0";
            const onTheWay = subtractDecimals(item.dispatched_quantity ?? "0", got, 3);
            const state = compareDecimals(onTheWay, "0") <= 0 ? "all" : compareDecimals(got, "0") > 0 ? "part" : "none";
            const unit = { base_unit_name: products[item.product_id]?.unit_name };
            return {
              state,
              text: (
                <>
                  <UnitQuantity value={got} unit={unit} plain />
                  {state === "part" ? (
                    <div className="text-[12px] font-normal text-[var(--muted)]">
                      {t("transfer.inTransit")} <UnitQuantity value={onTheWay} unit={unit} plain />
                    </div>
                  ) : null}
                </>
              ),
            };
          },
        },
      ]
    : [];

  return (
    <>
      <SheetPage
        stop={{ kind: "TRANSFER", id, number }}
        status={status}
        badge={legacy ? <StatusBadge tone="neutral" label={t("reports.legacyCompleted")} /> : <StatusBadge status={status} />}
        party={`${warehouse(transfer.source_warehouse_id)} → ${destination}`}
        total={
          moved
            ? {
                label: t("docPage.colReceived"),
                value: (
                  <>
                    <QuantityDisplay value={received} plain /> <span className="text-[var(--muted)]">/ <QuantityDisplay value={total} plain /></span>
                  </>
                ),
              }
            : { label: t("docPage.colToMove"), value: <QuantityDisplay value={total} plain /> }
        }
        places={
          receivable ? (
            <LinkedPlace
              href={`/transfers/${id}/receive`}
              icon={PackageCheck}
              label={t("docPage.receiveJob")}
              state={t("docPage.receivedShare", { pct: formatProgressPercent(share, false) })}
            />
          ) : null
        }
        banner={expired ? <Banner tone="warning" title={t("transfers.expiredInTransitBody")} /> : null}
        steps={legacy ? undefined : STEPS}
        next={t(next.text, { place: destination })}
        buttons={<StepButtons next={next} actions={actions} />}
        menu={menu}
        danger={danger}
        facts={[
          { label: t("reports.colCreated"), value: madeOn(history, locale) },
          { label: t("reports.colDispatchedAt"), value: day(transfer.dispatched_at) },
          { label: t("transfers.completedAt"), value: day(transfer.completed_at) },
        ]}
      >
        <GoodsTable
          quantity={t("docPage.colToMove")}
          rows={items.map((item) => {
            const product = products[item.product_id];
            const lot = item.batch_id === null ? undefined : lots[item.batch_id];
            return {
              id: item.id,
              name: product?.product_name ?? t("reports.productFallback", { id: item.product_id }),
              under: (
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="mono">{product?.sku}</span>
                  {item.batch_id === null ? null : (
                    <span>{t("docPage.lots", { lots: lot?.lot_no ?? `#${item.batch_id}` })}</span>
                  )}
                  {lot?.expiry_date ? <ExpiryBadge days={lot.days_to_expiry} isoDate={lot.expiry_date} /> : null}
                </span>
              ),
              ordered: <UnitQuantity value={item.quantity} unit={{ base_unit_name: product?.unit_name }} plain />,
            };
          })}
          columns={columns}
        />
        <Sections>
          <Notes title={t("transfers.remark")} text={transfer.remark} />
        </Sections>
      </SheetPage>
      {question}
    </>
  );
}
