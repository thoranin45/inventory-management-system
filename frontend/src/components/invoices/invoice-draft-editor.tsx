"use client";

import { FormProvider, useFieldArray, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";

import { ActionError } from "@/components/orders/order-dialog-parts";
import { LineQuantityPrice } from "@/components/orders/unit-quantity";
import { Button } from "@/components/ui/button";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { isApiError } from "@/lib/api/errors";
import { invoiceDraftInput, toInvoicePayload, type InvoiceDetail, type InvoiceDraftForm } from "@/lib/api/schemas/invoices";
import { sumDecimals } from "@/lib/decimal";
import { useT } from "@/lib/i18n/client";
import { useSaveInvoiceDraft } from "@/lib/query/invoices";
import { ChargeLines, chargePreview, discountedLinePreview } from "./charge-lines";
import { errorText, Field, inputCls, vatRegistered } from "./doc-parts";

/** A draft is changed where its lines are: discounts, descriptions, delivery and service lines, terms and notes. */
export function InvoiceDraftEditor({ invoice, onDone }: { invoice: InvoiceDetail; onDone: () => void }) {
  const t = useT();
  const save = useSaveInvoiceDraft();
  const products = invoice.items.filter((i) => i.item_type === "PRODUCT");
  const form = useForm<InvoiceDraftForm>({
    resolver: zodResolver(invoiceDraftInput),
    defaultValues: {
      credit_days: invoice.credit_days,
      notes: invoice.notes ?? "",
      items: products.map((i) => ({
        line_no: i.line_no,
        discount_amount: i.discount_amount === "0.00" ? "" : i.discount_amount,
        description: i.description,
      })),
      charges: invoice.items.flatMap((i) =>
        i.item_type === "PRODUCT"
          ? []
          : [{
              item_type: i.item_type,
              description: i.description,
              quantity: i.quantity.replace(/\.0+$/, ""),
              unit_price: i.unit_price,
              discount_amount: i.discount_amount === "0.00" ? "" : i.discount_amount,
            }],
      ),
    },
  });
  const { control, register, handleSubmit, formState } = form;
  const { fields } = useFieldArray({ control, name: "items" });
  const watched = useWatch({ control, name: "items" }) ?? [];
  const charges = useWatch({ control, name: "charges" }) ?? [];
  const total = sumDecimals([
    ...products.map((item, i) => discountedLinePreview(item.quantity, item.unit_price, watched[i]?.discount_amount ?? "", item.unit_factor)),
    ...charges.map(chargePreview),
  ]);
  const errors = formState.errors;
  // UAT U9: lines are before VAT; say so instead of presenting them as the invoice total.
  const vatOn = vatRegistered(invoice.seller_snapshot, invoice.vat_amount);

  const onSubmit = (values: InvoiceDraftForm) =>
    save.mutate(
      { id: invoice.id, payload: toInvoicePayload(values) },
      {
        onSuccess: () => {
          toast.success(t("invoices.savedToast"));
          onDone();
        },
        onError: (error) => toast.error(t("invoices.saveFailed"), { description: errorText(error, t("sales.somethingWrong")).message }),
      },
    );
  const apiErr = save.isError && isApiError(save.error) ? save.error : null;

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="wc-form flex flex-col gap-4" noValidate aria-label={t("invoices.editTitle")}>
      {fields.map((f, i) => {
        const item = products[i];
        return (
          <fieldset key={f.id} className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border)] p-3">
            <legend className="px-1 text-[12px] font-semibold text-[var(--muted)]">
              {item.line_no}. <LineQuantityPrice item={item} />
            </legend>
            <Field label={t("invoices.description")} hint={t("invoices.descriptionHint")} error={errors.items?.[i]?.description?.message} htmlFor={`inv-desc-${i}`}>
              <input id={`inv-desc-${i}`} className={inputCls} maxLength={300} {...register(`items.${i}.description`)} />
            </Field>
            <div className="grid grid-cols-2 items-end gap-3">
              <Field label={t("invoices.discount")} hint={t("invoices.discountHint")} error={errors.items?.[i]?.discount_amount?.message} htmlFor={`inv-disc-${i}`}>
                <input id={`inv-disc-${i}`} inputMode="decimal" className={inputCls} placeholder="0.00" {...register(`items.${i}.discount_amount`)} />
              </Field>
              <div className="pb-2 text-right text-[13px]">
                <MoneyDisplay value={discountedLinePreview(item.quantity, item.unit_price, watched[i]?.discount_amount ?? "", item.unit_factor)} className="font-semibold" />
              </div>
            </div>
          </fieldset>
        );
      })}

      <FormProvider {...form}>
        <ChargeLines firstNumber={Math.max(0, ...products.map((i) => i.line_no)) + 1} required={products.length === 0} />
      </FormProvider>

      <Field label={t("invoices.creditDays")} hint={t("invoices.creditDaysHint")} error={errors.credit_days?.message} htmlFor="inv-credit">
        <input id="inv-credit" inputMode="numeric" className={inputCls} {...register("credit_days", { valueAsNumber: true })} />
      </Field>
      <Field label={t("invoices.notes")} error={errors.notes?.message} htmlFor="inv-notes">
        <textarea id="inv-notes" className={`${inputCls} min-h-[76px] py-2`} {...register("notes")} />
      </Field>

      <section aria-label={t("invoices.totalPreview")} className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface-sunken)] p-3 text-[13px]">
        <div className="flex items-baseline justify-between">
          <span className="font-semibold">{t(vatOn ? "invoices.totalPreviewExVat" : "invoices.totalPreview")}</span>
          <MoneyDisplay value={total} className="text-[15px] font-semibold" />
        </div>
        <p className="mt-1 text-[12px] text-[var(--muted)]">{t(vatOn ? "invoices.previewNoteVat" : "invoices.previewNote")}</p>
      </section>

      {apiErr ? <ActionError message={apiErr.userMessage} requestId={apiErr.requestId} /> : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>{t("orders.cancel")}</Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending ? t("masterData.saving") : t("invoices.saveDraft")}
        </Button>
      </div>
    </form>
  );
}
