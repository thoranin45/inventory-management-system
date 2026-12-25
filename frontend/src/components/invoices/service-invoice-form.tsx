"use client";

import * as React from "react";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import type { ComboboxItem } from "@/components/ui/combobox";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { ActionError } from "@/components/orders/order-dialog-parts";
import { CustomerPicker } from "@/components/payments/payment-parts";
import {
  serviceInvoiceInput,
  toServiceInvoicePayload,
  type InvoiceDetail,
  type ServiceInvoiceForm,
} from "@/lib/api/schemas/invoices";
import { sumDecimals } from "@/lib/decimal";
import { useLinger } from "@/lib/hooks/use-linger";
import { useT } from "@/lib/i18n/client";
import { useCreateServiceInvoice } from "@/lib/query/invoices";
import { ChargeLines, chargePreview, newCharge } from "./charge-lines";
import { errorText, Field, inputCls } from "./doc-parts";

/** An invoice for services only: a customer and at least one line, no sales order. */
function ServiceForm({ onClose, onSaved }: { onClose: () => void; onSaved: (invoice: InvoiceDetail) => void }) {
  const t = useT();
  const create = useCreateServiceInvoice();
  const [customer, setCustomer] = React.useState<ComboboxItem | null>(null);
  const form = useForm<ServiceInvoiceForm>({
    resolver: zodResolver(serviceInvoiceInput),
    defaultValues: { customer_id: 0, credit_days: "", notes: "", charges: [newCharge("SERVICE")] },
  });
  const { control, register, handleSubmit, setValue, formState: { errors, isSubmitted } } = form;
  const charges = useWatch({ control, name: "charges" }) ?? [];

  const onSubmit = (values: ServiceInvoiceForm) =>
    create.mutate(toServiceInvoicePayload(values), {
      onSuccess: (invoice) => {
        toast.success(t("invoices.createdToast"));
        onSaved(invoice);
      },
    });

  return (
    <FormProvider {...form}>
      <form onSubmit={handleSubmit(onSubmit)} className="wc-form flex flex-col gap-4" noValidate aria-label={t("invoices.serviceTitle")}>
        <p className="text-[13px] text-[var(--muted)]">{t("invoices.serviceIntro")}</p>
        <CustomerPicker
          id="svc-customer"
          value={customer}
          error={errors.customer_id?.message}
          onPick={(item) => {
            setCustomer(item);
            setValue("customer_id", item?.id ?? 0, { shouldValidate: isSubmitted });
          }}
        />
        <ChargeLines firstNumber={1} required />
        <Field label={t("invoices.creditDays")} hint={t("invoices.creditDaysBlankHint")} error={errors.credit_days?.message} htmlFor="svc-credit">
          <input id="svc-credit" inputMode="numeric" autoComplete="off" className={inputCls} {...register("credit_days")} />
        </Field>
        <Field label={t("invoices.notes")} error={errors.notes?.message} htmlFor="svc-notes">
          <textarea id="svc-notes" className={`${inputCls} min-h-[76px] py-2`} {...register("notes")} />
        </Field>

        <section aria-label={t("invoices.totalPreview")} className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface-sunken)] p-3 text-[13px]">
          <div className="flex items-baseline justify-between">
            <span className="font-semibold">{t("invoices.totalPreview")}</span>
            <MoneyDisplay value={sumDecimals(charges.map(chargePreview))} className="text-[15px] font-semibold" />
          </div>
          <p className="mt-1 text-[12px] text-[var(--muted)]">{t("invoices.servicePreviewNote")}</p>
        </section>

        {create.isError ? <ActionError {...errorText(create.error, t("sales.somethingWrong"))} /> : null}
        <div className="sticky -bottom-4 -mx-4 -mb-4 flex justify-end gap-2 border-t border-[var(--border)] bg-[var(--surface)] px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3">
          <Button variant="ghost" onClick={onClose}>{t("orders.cancel")}</Button>
          <Button type="submit" variant="primary" disabled={create.isPending}>
            {create.isPending ? t("masterData.saving") : t("invoices.saveDraft")}
          </Button>
        </div>
      </form>
    </FormProvider>
  );
}

export function ServiceInvoiceDrawer({ open, onOpenChange, onSaved }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onSaved: (invoice: InvoiceDetail) => void;
}) {
  const t = useT();
  const shown = useLinger(open);
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent title={t("invoices.serviceTitle")}>
        {/* another one each time, so every invoice starts empty */}
        {shown ? <ServiceForm key={shown} onClose={() => onOpenChange(false)} onSaved={onSaved} /> : null}
      </DrawerContent>
    </Drawer>
  );
}
