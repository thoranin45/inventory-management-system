"use client";

import * as React from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";

import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { Switch } from "@/components/ui/switch";
import { isApiError } from "@/lib/api/errors";
import {
  productUpdateInput,
  type ProductDetail,
  type ProductUpdateInput,
} from "@/lib/api/schemas/products";
import { useProduct, useUpdateProduct } from "@/lib/query/products";
import { useT } from "@/lib/i18n/client";
import { formMessageText, masterDataErrorText } from "@/lib/master-data-copy";
import { CategoryPicker, NamePicker, ProductField, TrackingFields, productInputCls } from "./product-form-fields";

type FormValues = {
  sku: string;
  barcode: string;
  product_name: string;
  price: string;
  category_id: number | null;
  base_unit_id: number | null;
  brand_id: number | null;
  track_batch: boolean;
  track_expiry: boolean;
  sell_in_line: boolean;
};

function toForm(p: ProductDetail): FormValues {
  return {
    sku: p.sku,
    barcode: p.barcode ?? "",
    product_name: p.product_name,
    price: p.price ?? "",
    category_id: p.category_id,
    base_unit_id: p.base_unit_id ?? null,
    brand_id: p.brand_id ?? null,
    track_batch: p.track_batch,
    track_expiry: p.track_expiry,
    sell_in_line: p.sell_in_line ?? false,
  };
}

/** Only the fields that actually changed are sent (PUT merges via exclude_unset). */
function diff(before: FormValues, after: FormValues): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (after.sku !== before.sku) patch.sku = after.sku;
  if (after.barcode !== before.barcode) patch.barcode = after.barcode;
  if (after.product_name !== before.product_name) patch.product_name = after.product_name;
  if (after.price !== before.price) patch.price = after.price;
  if (after.category_id !== before.category_id) patch.category_id = after.category_id;
  if (after.base_unit_id !== before.base_unit_id) patch.base_unit_id = after.base_unit_id;
  if (after.brand_id !== before.brand_id) patch.brand_id = after.brand_id;
  if (after.track_batch !== before.track_batch) patch.track_batch = after.track_batch;
  if (after.track_expiry !== before.track_expiry) patch.track_expiry = after.track_expiry;
  if (after.sell_in_line !== before.sell_in_line) patch.sell_in_line = after.sell_in_line;
  return patch;
}

export function ProductEditForm({ product, onClose, onSaved }: { product: ProductDetail; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const fm = (m: string | undefined) => formMessageText(t, m);
  const initial = React.useMemo(() => toForm(product), [product]);
  const {
    control,
    register,
    handleSubmit,
    setValue,
    setError,
    formState: { errors },
  } = useForm<FormValues>({ defaultValues: initial, mode: "onBlur" });
  const update = useUpdateProduct();
  const [formError, setFormError] = React.useState<{ message: string; requestId?: string } | null>(null);

  const trackBatch = useWatch({ control, name: "track_batch" });
  const trackExpiry = useWatch({ control, name: "track_expiry" });
  const categoryId = useWatch({ control, name: "category_id" });
  const unitId = useWatch({ control, name: "base_unit_id" });
  const brandId = useWatch({ control, name: "brand_id" });
  const sellInLine = useWatch({ control, name: "sell_in_line" });

  const hadInventoryHistory = product.stock_qty !== "0" && product.stock_qty !== "0.000";

  const submit = (values: FormValues) => {
    setFormError(null);
    const patch = diff(initial, values);
    if (Object.keys(patch).length === 0) {
      toast.message(t("product.noChanges"));
      onClose();
      return;
    }
    const parsed = productUpdateInput.safeParse(patch);
    if (!parsed.success) {
      for (const issue of (parsed.error as z.ZodError).issues) {
        const key = String(issue.path[0] ?? "") as keyof FormValues;
        if (key) setError(key, { message: issue.message });
      }
      return;
    }
    update.mutate(
      { id: product.id, patch: parsed.data as ProductUpdateInput },
      {
        onSuccess: (data) => {
          toast.success(t("product.updated", { sku: data.sku }));
          onSaved();
          onClose();
        },
        onError: (error) => {
          if (isApiError(error) && error.kind === "validation" && error.details.length) {
            for (const d of error.details) {
              if (d.field && d.field in initial) setError(d.field as keyof FormValues, { message: d.message });
            }
            return;
          }
          if (isApiError(error)) {
            setFormError({ message: masterDataErrorText(t, error.message, error.userMessage), requestId: error.requestId });
          } else {
            setFormError({ message: t("product.couldNotUpdate") });
          }
        },
      },
    );
  };

  return (
    <form onSubmit={handleSubmit(submit)} className="wc-form flex flex-col gap-4" noValidate>
      <ProductField label={t("product.sku")} htmlFor="pe-sku" required error={fm(errors.sku?.message)}>
        <input id="pe-sku" className={productInputCls} autoComplete="off" {...register("sku")} />
      </ProductField>

      <ProductField label={t("product.productName")} htmlFor="pe-name" required error={fm(errors.product_name?.message)}>
        <input id="pe-name" className={productInputCls} autoComplete="off" {...register("product_name")} />
      </ProductField>

      <ProductField
        label={t("product.barcode")}
        htmlFor="pe-barcode"
        hint={t("product.barcodeHintEdit")}
        error={fm(errors.barcode?.message)}
      >
        <input id="pe-barcode" className={productInputCls} autoComplete="off" {...register("barcode")} />
      </ProductField>

      <ProductField label={t("product.unitPrice")} htmlFor="pe-price" required error={fm(errors.price?.message)}>
        <input id="pe-price" inputMode="decimal" className={productInputCls} placeholder="0.00" {...register("price")} />
      </ProductField>

      <CategoryPicker
        value={categoryId}
        onChange={(id) => setValue("category_id", id, { shouldValidate: true })}
        error={fm(errors.category_id?.message)}
      />

      <div className="grid gap-3 min-[480px]:grid-cols-2">
        <NamePicker kind="unit" value={unitId} currentName={product.unit_name} onChange={(id) => setValue("base_unit_id", id)} error={fm(errors.base_unit_id?.message)} />
        <NamePicker kind="brand" value={brandId} currentName={product.brand_name} onChange={(id) => setValue("brand_id", id)} error={fm(errors.brand_id?.message)} />
      </div>

      <TrackingFields
        trackBatch={trackBatch}
        trackExpiry={trackExpiry}
        disabled={hadInventoryHistory}
        disabledReason={t("product.trackingLocked")}
        onChange={(next) => {
          setValue("track_batch", next.track_batch);
          setValue("track_expiry", next.track_expiry);
        }}
        error={fm(errors.track_expiry?.message)}
      />

      <Switch
        checked={sellInLine}
        onCheckedChange={(on) => setValue("sell_in_line", on)}
        label={t("product.sellInLine")}
        description={t("product.sellInLineHint")}
        className="min-h-11"
      />

      {formError ? (
        <p role="alert" className="rounded-[var(--r-sm)] bg-[var(--danger-subtle)] p-2 text-[12px] text-[var(--danger)]">
          {formError.message}
          {formError.requestId ? (
            <span className="mt-1 block text-[11px] text-[var(--muted)]">
              {t("common.requestId")} <span className="mono select-all">{formError.requestId}</span>
            </span>
          ) : null}
        </p>
      ) : null}

      <div className="sticky -bottom-4 -mx-4 -mb-4 flex justify-end gap-2 border-t border-[var(--border)] bg-[var(--surface)] px-4 pb-4 pt-3">
        <Button variant="ghost" onClick={onClose}>
          {t("product.cancel")}
        </Button>
        <Button type="submit" variant="primary" disabled={update.isPending}>
          {update.isPending ? t("product.saving") : t("product.saveChanges")}
        </Button>
      </div>
    </form>
  );
}

export function EditProductDrawer({
  productId,
  open,
  onOpenChange,
  onSaved,
}: {
  productId: number | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onSaved: () => void;
}) {
  const t = useT();
  const { data, isLoading, isError, error, refetch } = useProduct(open ? productId : null);
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent title={t("product.editProduct")}>
        {isLoading ? (
          <LoadingState label={t("product.loadingProduct")} />
        ) : isError ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : data ? (
          <ProductEditForm product={data} onClose={() => onOpenChange(false)} onSaved={onSaved} />
        ) : null}
      </DrawerContent>
    </Drawer>
  );
}
