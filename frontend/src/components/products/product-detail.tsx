"use client";

import * as React from "react";
import Link from "next/link";
import { PackagePlus, Pencil, Power, RotateCcw } from "lucide-react";
import { toast } from "sonner";

import { Card, Row } from "@/components/document-page/parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { QuantityDisplay, MoneyDisplay } from "@/components/ui/quantity-display";
import { StatusBadge } from "@/components/ui/status-badge";
import { StockTriad } from "@/components/ui/stock-triad";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { StockFlow } from "@/components/stock/stock-flow";
import { useSession } from "@/components/session-provider";
import { isApiError } from "@/lib/api/errors";
import { useT } from "@/lib/i18n/client";
import { DAILY_IN_OUT_DAYS } from "@/lib/query/hooks";
import { useAllCategories } from "@/lib/query/master-data";
import { useDeactivateProduct, useProduct, useRestoreProduct } from "@/lib/query/products";
import { canShowAction } from "@/lib/auth/permissions";
import { productErrorCopy, type ProductRow } from "@/lib/api/schemas/products";
import { compareDecimals, isZero } from "@/lib/decimal";
import { ProductEditForm } from "./edit-product";
import { ProductImagePanel } from "./product-image";
import { ProductCodes } from "./product-codes";
import { ProductBalances } from "./product-balances";
import { ProductUnits } from "./product-units";

/** Below this the dashboard says "almost out" (`_low_stock_threshold` in attention_service.py). */
function lowStockAt({ safety_stock: safety, minimum_stock: minimum }: ProductRow): string {
  return [safety, minimum].find((n) => n && compareDecimals(n, "0") > 0) ?? "10";
}

/** Only what needs a look: on most days a product has none of these. */
function AlsoCounted({ product }: { product: ProductRow }) {
  const t = useT();
  const all = [
    { label: t("product.expired"), value: product.expired_quantity, tone: "text-[var(--danger)]" },
    { label: t("product.nearExpiry"), value: product.near_expiry_quantity, tone: "text-[var(--warning)]" },
    { label: t("stock.inTransit"), value: product.transit_quantity, tone: "" },
  ].filter((part) => !isZero(part.value));
  if (all.length === 0) return null;
  return (
    <p className="-mt-3 flex flex-wrap gap-x-5 text-[13px] text-[var(--muted)]">
      {all.map((part) => (
        <span key={part.label} className={part.tone}>
          {part.label} <QuantityDisplay value={part.value} plain className="font-semibold" />
        </span>
      ))}
    </p>
  );
}

/* --------------------------------------------------- deactivate / restore === */

function ActivationDialog({
  product,
  open,
  onOpenChange,
  onDone,
}: {
  product: ProductRow;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onDone: () => void;
}) {
  const t = useT();
  const deactivate = useDeactivateProduct();
  const restore = useRestoreProduct();
  const pending = deactivate.isPending || restore.isPending;
  const [err, setErr] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [prevOpen, setPrevOpen] = React.useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (err) setErr(null);
  }

  const isActive = product.is_active;
  const run = () => {
    setErr(null);
    const m = isActive ? deactivate : restore;
    m.mutate(product.id, {
      onSuccess: () => {
        toast.success(t(isActive ? "product.deactivated" : "product.restored", { sku: product.sku }));
        onOpenChange(false);
        onDone();
      },
      onError: (error) => {
        if (isApiError(error)) setErr({ message: productErrorCopy(error.message) ?? error.userMessage, requestId: error.requestId });
        else setErr({ message: t("common.somethingWrong") });
      },
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t(isActive ? "product.deactivateTitle" : "product.restoreTitle", { sku: product.sku })}
        description={t(isActive ? "product.deactivateBody" : "product.restoreBody")}
      >
        {err ? (
          <p role="alert" className="rounded-[var(--r-sm)] bg-[var(--danger-subtle)] p-2 text-[12px] text-[var(--danger)]">
            {err.message}
            {err.requestId ? (
              <span className="mt-1 block text-[11px] text-[var(--muted)]">
                {t("common.requestId")} <span className="mono select-all">{err.requestId}</span>
              </span>
            ) : null}
          </p>
        ) : null}
        <div className="mt-1 flex justify-end gap-2">
          <DialogClose asChild>
            <Button variant="ghost">{t("product.keepAsIs")}</Button>
          </DialogClose>
          <Button variant={isActive ? "danger" : "primary"} onClick={run} disabled={pending}>
            {pending ? t("product.working") : t(isActive ? "product.deactivateProduct" : "product.restoreProduct")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- body ==== */

function ProductDetailBody({ product, onClose }: { product: ProductRow; onClose: () => void }) {
  const t = useT();
  const { user } = useSession();
  const canWrite = canShowAction(user.role, "product:update");
  const categoriesQ = useAllCategories();
  const detailQ = useProduct(product.id);

  const [editing, setEditing] = React.useState(false);
  const [activationOpen, setActivationOpen] = React.useState(false);

  const categoryName =
    product.category_id == null
      ? "—"
      : categoriesQ.data?.find((c) => c.id === product.category_id)?.category_name ??
        t("product.categoryFallback", { id: product.category_id });
  const tracking = product.track_expiry ? "product.trackModeExpiry" : product.track_batch ? "product.trackModeBatch" : "product.trackModeNone";

  if (editing) {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <div className="text-[14px] font-semibold">{t("product.editTitle", { sku: product.sku })}</div>
        </div>
        {detailQ.isLoading ? (
          <LoadingState label={t("product.loadingProduct")} />
        ) : detailQ.isError ? (
          <ErrorState error={detailQ.error} onRetry={() => void detailQ.refetch()} />
        ) : detailQ.data ? (
          <ProductEditForm
            product={detailQ.data}
            onClose={() => setEditing(false)}
            onSaved={() => {
              setEditing(false);
              void detailQ.refetch();
            }}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="mono text-[13px] text-[var(--muted)]">{product.sku}</span>
        <StatusBadge status={product.is_active ? "active" : "inactive"} />
        <div className="ml-auto flex flex-wrap gap-2">
          {canWrite ? (
            <>
              {product.is_active ? (
                <Button variant="ghost" onClick={() => setActivationOpen(true)}>
                  <Power aria-hidden className="h-4 w-4" />
                  {t("product.deactivate")}
                </Button>
              ) : (
                <Button variant="primary" onClick={() => setActivationOpen(true)}>
                  <RotateCcw aria-hidden className="h-4 w-4" />
                  {t("product.restore")}
                </Button>
              )}
              <Button variant="secondary" onClick={() => setEditing(true)}>
                <Pencil aria-hidden className="h-4 w-4" />
                {t("product.edit")}
              </Button>
            </>
          ) : null}
          {product.is_active ? (
            <Button variant="primary" asChild>
              <Link href={`/stock-in?product=${product.id}`}>
                <PackagePlus aria-hidden className="h-4 w-4" />
                {t("nav.stockIn")}
              </Link>
            </Button>
          ) : null}
        </div>
      </div>

      <StockTriad
        plain
        onHand={product.owned_quantity}
        reserved={product.reserved_quantity}
        available={product.operational_available_quantity}
      />
      <AlsoCounted product={product} />

      {/* what there is of it at the left, what it is at the right */}
      <div className="grid items-start gap-x-6 gap-y-5 @min-[640px]:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-5">
          <Card title={t("stock.lotsAndLocations")}>
            <ProductBalances productId={product.id} plain />
          </Card>
          <Card title={t("stockFlow.title", { n: DAILY_IN_OUT_DAYS })}>
            <StockFlow product={{ id: product.id, unit: product.unit_name ?? null }} />
          </Card>
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          <Card title={t("product.identity")}>
            <Row label={t("product.unitPrice")}>{product.price ? <MoneyDisplay value={product.price} className="font-semibold" /> : "—"}</Row>
            <Row label={t("product.barcode")}><span className="mono">{product.barcode ?? "—"}</span></Row>
            <Row label={t("product.category")}>{categoryName}</Row>
            <Row label={t("product.unit")}>{product.unit_name ?? "—"}</Row>
            <Row label={t("product.brand")}>{product.brand_name ?? "—"}</Row>
            <Row label={t("product.trackingMode")}>{t(tracking)}</Row>
            <Row label={t("product.lowStockAt")}><QuantityDisplay value={lowStockAt(product)} plain /></Row>
            <Row label={t("product.sellInLine")}>{t((detailQ.data ?? product).sell_in_line ? "product.yes" : "product.no")}</Row>
          </Card>
          <Card title={t("lineUnit.title")}>
            <ProductUnits product={detailQ.data ?? product} canEdit={canWrite} />
          </Card>
          <Card title={t("product.image")}>
            <ProductImagePanel product={product} canEdit={canWrite} />
          </Card>
          <Card title={t("product.codes")}>
            <ProductCodes productId={product.id} hasBarcode={!!product.barcode} />
          </Card>
        </div>
      </div>

      {canWrite ? (
        <ActivationDialog product={product} open={activationOpen} onOpenChange={setActivationOpen} onDone={onClose} />
      ) : null}
    </div>
  );
}

export function ProductDetailDrawer({
  product,
  open,
  onOpenChange,
}: {
  product: ProductRow | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const t = useT();
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent title={product ? product.product_name : t("product.product")}>
        {product ? (
          <ProductDetailBody product={product} onClose={() => onOpenChange(false)} />
        ) : (
          <EmptyState message={t("product.noneSelected")} />
        )}
      </DrawerContent>
    </Drawer>
  );
}
