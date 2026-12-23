"use client";

import * as React from "react";
import {
  useFieldArray,
  useForm,
  useWatch,
  type Control,
  type UseFormRegister,
} from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxItem } from "@/components/ui/combobox";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { LineAmounts, lineTotalPreview } from "@/components/orders/line-amounts";
import { ActionError } from "@/components/orders/order-dialog-parts";
import { OrderSummary } from "@/components/orders/order-summary";
import { useOrderCopy } from "@/components/orders/use-order-copy";
import { isApiError } from "@/lib/api/errors";
import { isDecimalString, roundHalfUp, sumDecimals } from "@/lib/decimal";
import { useT } from "@/lib/i18n/client";
import { formMessage, saveErrorMessage } from "@/lib/order-copy";
import { useGlobalSearch } from "@/lib/query/hooks";
import { useListPriceFill } from "@/lib/query/list-price";
import { useCustomerSearch, useSaveSalesOrder, useSellableStock } from "@/lib/query/sales";
import {
  createSalesOrderInput,
  type SalesChannel,
  type SalesMutationResult,
  type SalesOrderDetail,
} from "@/lib/api/schemas/sales";
import { baseQuantity, toApiLine, toFormUnit } from "@/lib/api/schemas/units";
import { detailsOf, NO_DETAILS, OrderDetailsFields } from "./order-details";
import { ChannelSelect, emptyShipToForm, parseShipTo, ShipToFields, shipToForm, type ShipToForm } from "./ship-to-fields";

// C1: channel, ship-to and details live beside the react-hook-form values and join them on submit.
const orderLinesInput = createSalesOrderInput.pick({ customer_id: true, items: true });
type FormValues = z.infer<typeof orderLinesInput>;

/** The order a form starts from: a draft to write again, or any order to order the same once more. */
export interface OrderSource {
  mode: "edit" | "repeat";
  order: SalesOrderDetail;
  productOf: (id: number) => { name: string; sku: string };
}

/**
 * The PO number and the promised date belong to one order, so a repeat starts
 * without them. A ship-to that was only a copy of the customer's details is
 * copied again; one typed for the order is kept.
 */
function startFrom(source: OrderSource | null) {
  if (!source) return { lines: [{ ...EMPTY_LINE }], details: NO_DETAILS, elsewhere: false };
  const { order, mode } = source;
  const details = detailsOf(order);
  return {
    lines: order.items.map((i) => ({ product_id: i.product_id, ...toFormUnit(i), unit_price: roundHalfUp(i.unit_price, 2) })),
    details: mode === "edit" ? details : { ...NO_DETAILS, notes: details.notes },
    elsewhere: !!order.ship_to && order.ship_to.matches_customer === false,
  };
}

const EMPTY_LINE = { product_id: 0, quantity: "", unit_price: "", unit_id: null, unit_factor: "1" };

function Field({ label, error, children, htmlFor }: { label: string; error?: string; children: React.ReactNode; htmlFor?: string }) {
  const copy = useOrderCopy();
  return (
    <label className="flex flex-col gap-1" htmlFor={htmlFor}>
      <span className="text-[12px] font-semibold text-[var(--muted)]">{label}</span>
      {children}
      {error ? <span className="text-[12px] text-[var(--danger)]">{copy(formMessage(error))}</span> : null}
    </label>
  );
}

/* ---------------- customer selector ---------------- */
function CustomerField({
  value,
  onPick,
  error,
}: {
  value: ComboboxItem | null;
  onPick: (item: ComboboxItem | null) => void;
  error?: string;
}) {
  const t = useT();
  const [term, setTerm] = React.useState("");
  const debounced = useDebounced(term, 250);
  const { data, isFetching } = useCustomerSearch(debounced);
  const items: ComboboxItem[] = (data ?? []).map((c) => ({
    id: c.id,
    label: c.customer_name,
    sublabel: [c.phone, c.email].filter(Boolean).join(" · ") || undefined,
  }));
  return (
    <Field label={t("sales.customer")} error={error} htmlFor="so-customer">
      <Combobox
        id="so-customer"
        ariaLabel={t("sales.searchCustomers")}
        value={value}
        onChange={onPick}
        onSearch={setTerm}
        items={items}
        loading={isFetching}
        placeholder={t("sales.searchCustomersPlaceholder")}
        emptyText={t("sales.noCustomers")}
      />
    </Field>
  );
}

/* ---------------- one product line ---------------- */
function ProductLine({
  index,
  control,
  register,
  onProduct,
  onUnit,
  onRemove,
  canRemove,
  errors,
  selectedLabel,
  stock,
  onListPrice,
}: {
  index: number;
  control: Control<FormValues>;
  register: UseFormRegister<FormValues>;
  onProduct: (index: number, item: ComboboxItem | null) => void;
  onUnit: (index: number, ...choice: Parameters<React.ComponentProps<typeof LineAmounts>["onUnit"]>) => void;
  onRemove: () => void;
  canRemove: boolean;
  errors: { product_id?: string; quantity?: string; unit_price?: string; unit_id?: string };
  selectedLabel: ComboboxItem | null;
} & Pick<React.ComponentProps<typeof LineAmounts>, "stock" | "onListPrice">) {
  const t = useT();
  const [term, setTerm] = React.useState("");
  const debounced = useDebounced(term, 250);
  const search = useGlobalSearch(debounced, debounced.trim().length >= 2);
  const items: ComboboxItem[] = (search.data?.results ?? [])
    .filter((r) => r.type === "product")
    .map((r) => ({ id: Number(r.id), label: r.label, sublabel: r.sublabel ?? undefined }));

  const line = useWatch({ control, name: `items.${index}` });
  const n = index + 1;

  return (
    <div className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[12px] font-semibold text-[var(--muted)]">{t("orders.lineN", { n })}</span>
        {canRemove ? (
          <Button size="icon" variant="ghost" aria-label={t("orders.removeLine", { n })} onClick={onRemove}>
            <Trash2 aria-hidden className="h-4 w-4" />
          </Button>
        ) : null}
      </div>

      <div className="flex flex-col gap-3">
        <Field label={t("orders.product")} error={errors.product_id} htmlFor={`so-line-${index}-product`}>
          <Combobox
            id={`so-line-${index}-product`}
            ariaLabel={t("orders.searchProductsForLine", { n })}
            value={selectedLabel}
            onChange={(item) => onProduct(index, item)}
            onSearch={setTerm}
            items={items}
            loading={search.isFetching}
            placeholder={t("orders.searchProductsPlaceholder")}
            emptyText={debounced.trim().length < 2 ? t("task.typeTwo") : t("task.noProducts")}
          />
        </Field>

        <LineAmounts
          idPrefix={`so-line-${index}`}
          productId={line?.product_id ?? 0}
          line={line}
          quantityField={register(`items.${index}.quantity`)}
          priceField={register(`items.${index}.unit_price`)}
          errors={errors}
          onUnit={(...choice) => onUnit(index, ...choice)}
          stock={stock}
          onListPrice={onListPrice}
        />
      </div>
    </div>
  );
}

/* ---------------- form ---------------- */
function OrderForm({ source, onClose, onSaved }: { source: OrderSource | null; onClose: () => void; onSaved: (r: SalesMutationResult) => void }) {
  const t = useT();
  const [start] = React.useState(() => startFrom(source));
  const editing = source?.mode === "edit";
  const copy = useOrderCopy();
  const {
    control,
    register,
    handleSubmit,
    setValue,
    getValues,
    formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(orderLinesInput),
    defaultValues: { customer_id: source?.order.customer_id ?? 0, items: start.lines },
    mode: "onBlur",
  });
  const { fields, append, remove } = useFieldArray({ control, name: "items" });
  const save = useSaveSalesOrder(editing ? source.order.id : null);
  const listPrice = useListPriceFill();

  const [customer, setCustomer] = React.useState<ComboboxItem | null>(() =>
    source?.order.customer_id != null
      ? { id: source.order.customer_id, label: source.order.customer_name ?? t("sales.customerRef", { id: source.order.customer_id }) }
      : null,
  );
  const [productLabels, setProductLabels] = React.useState<Record<number, ComboboxItem | null>>(() =>
    Object.fromEntries(
      (source?.order.items ?? []).map((i, index) => {
        const { name, sku } = source!.productOf(i.product_id);
        return [index, { id: i.product_id, label: name, sublabel: sku || undefined }];
      }),
    ),
  );
  const [details, setDetails] = React.useState(start.details);
  // C1
  const [channel, setChannel] = React.useState<SalesChannel>(source?.order.sales_channel ?? "DIRECT");
  const [shipElsewhere, setShipElsewhere] = React.useState(start.elsewhere);
  const [shipForm, setShipForm] = React.useState<ShipToForm>(() => (start.elsewhere ? shipToForm(source!.order.ship_to) : emptyShipToForm()));
  const [shipErrors, setShipErrors] = React.useState<Record<string, string>>({});

  const items = useWatch({ control, name: "items" });
  const grandTotal = sumDecimals(
    (items ?? []).map((it) => lineTotalPreview(it?.quantity, it?.unit_price)),
    2,
  );

  // confirming takes from one stock per product, however many lines it is on
  const sellable = useSellableStock((items ?? []).map((it) => it?.product_id ?? 0)).data ?? {};
  const stockOf = (productId: number) =>
    productId > 0 && sellable[productId] !== undefined
      ? {
          available: sellable[productId],
          asked: sumDecimals((items ?? []).filter((it) => it?.product_id === productId).map((it) => baseQuantity(it).trim()).filter(isDecimalString), 3),
        }
      : undefined;

  const pickCustomer = (item: ComboboxItem | null) => {
    // the address an order started with was for its own customer
    if (start.elsewhere && item && item.id !== customer?.id) setShipElsewhere(false);
    setCustomer(item);
    setValue("customer_id", item?.id ?? 0, { shouldValidate: true });
  };
  const pickProduct = (index: number, item: ComboboxItem | null) => {
    setProductLabels((m) => ({ ...m, [index]: item }));
    setValue(`items.${index}.product_id`, item?.id ?? 0, { shouldValidate: true });
    setValue(`items.${index}.unit_id`, null, { shouldValidate: true });
    setValue(`items.${index}.unit_factor`, "1");
    if (!item) return;
    void listPrice.forProduct(index, item.id, priceLine(index));
  };
  const priceLine = (index: number) => ({
    read: () => getValues(`items.${index}`),
    write: (price: string) => setValue(`items.${index}.unit_price`, price, { shouldValidate: price !== "" }),
  });
  const pickUnit: React.ComponentProps<typeof ProductLine>["onUnit"] = (index, choice, unit, price) => {
    setValue(`items.${index}.unit_id`, choice.unit_id, { shouldValidate: true });
    setValue(`items.${index}.unit_factor`, choice.unit_factor);
    listPrice.forUnit(index, unit, price, priceLine(index));
  };

  const rootError = errors.items?.root?.message ?? errors.items?.message;

  // one submit → one un-keyed request, never retried; what is left blank is left out
  const onSubmit = (values: FormValues) => {
    let shipTo;
    if (shipElsewhere) {
      const parsed = parseShipTo(shipForm);
      setShipErrors(parsed.errors);
      if (!parsed.data) return;
      shipTo = parsed.data;
    }
    // DIRECT and "the customer's details" are the API defaults: the request then stays as it always was.
    const told = Object.fromEntries(Object.entries(details).filter(([, v]) => v.trim() !== ""));
    save.mutate({ ...values, items: values.items.map(toApiLine), ...told, ...(channel !== "DIRECT" ? { sales_channel: channel } : {}), ...(shipTo ? { ship_to: shipTo } : {}) }, {
      onSuccess: (data) => {
        const order = data.so_number ?? t("sales.draft");
        toast.success(t(editing ? "sales.updatedToast" : "sales.createdToast", { order }), { description: t("sales.createdHint") });
        onSaved(data);
      },
      onError: (error) => {
        const msg = isApiError(error) ? copy(saveErrorMessage(error.userMessage)) : t("sales.createFailedFallback");
        const rid = isApiError(error) ? error.requestId : undefined;
        toast.error(t(editing ? "sales.updateFailed" : "orders.createFailed"), { description: rid ? `${msg} · ${t("task.requestRef", { id: rid })}` : msg });
      },
    });
  };

  const apiErr = save.isError && isApiError(save.error) ? save.error : null;

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="wc-form flex flex-col gap-4">
      {source?.mode === "repeat" ? (
        <p className="rounded-[var(--r-md)] bg-[var(--accent-subtle)] p-3 text-[13px]">{t("sales.repeatNote", { order: source.order.so_number ?? "" })}</p>
      ) : null}
      <CustomerField value={customer} onPick={pickCustomer} error={errors.customer_id?.message} />
      <ChannelSelect id="so-channel" value={channel} onChange={setChannel} />

      {/* C1: where this order ships (default: the customer's own details, copied when the order is created) */}
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-[12px] font-semibold text-[var(--muted)]">{t("sales.shipTo")}</legend>
        <label className="flex items-center gap-2 text-[13px]">
          <input type="radio" name="so-ship-mode" checked={!shipElsewhere} onChange={() => setShipElsewhere(false)} />
          {t("sales.shipToCustomer")}
        </label>
        <label className="flex items-center gap-2 text-[13px]">
          <input
            type="radio"
            name="so-ship-mode"
            checked={shipElsewhere}
            onChange={() => {
              setShipElsewhere(true);
              if (!shipForm.name && customer) setShipForm((f) => ({ ...f, name: customer.label }));
            }}
          />
          {t("sales.shipToOther")}
        </label>
        {shipElsewhere ? (
          <div className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-3">
            <ShipToFields
              idPrefix="so-ship-to"
              value={shipForm}
              errors={shipErrors}
              onChange={(next) => {
                setShipForm(next);
                setShipErrors({});
              }}
            />
          </div>
        ) : null}
      </fieldset>

      <OrderDetailsFields idPrefix="so" value={details} onChange={setDetails} />

      <div className="flex flex-col gap-3">
        {fields.map((f, i) => (
          <ProductLine
            key={f.id}
            index={i}
            control={control}
            register={register}
            onProduct={pickProduct}
            onUnit={pickUnit}
            onRemove={() => {
              remove(i);
              setProductLabels((m) => {
                const next: Record<number, ComboboxItem | null> = {};
                Object.entries(m).forEach(([k, v]) => {
                  const n = Number(k);
                  if (n < i) next[n] = v;
                  else if (n > i) next[n - 1] = v;
                });
                return next;
              });
            }}
            canRemove={fields.length > 1}
            selectedLabel={productLabels[i] ?? null}
            stock={stockOf(items?.[i]?.product_id ?? 0)}
            onListPrice={(price) => setValue(`items.${i}.unit_price`, price, { shouldValidate: true })}
            errors={{
              product_id: errors.items?.[i]?.product_id?.message,
              quantity: errors.items?.[i]?.quantity?.message,
              unit_price: errors.items?.[i]?.unit_price?.message,
              unit_id: errors.items?.[i]?.unit_id?.message,
            }}
          />
        ))}
        <Button variant="secondary" onClick={() => append({ ...EMPTY_LINE })} className="self-start">
          <Plus aria-hidden className="h-4 w-4" />
          {t("orders.addLine")}
        </Button>
      </div>

      {/* D-R5-1: an inline summary, not a review step */}
      <OrderSummary partyLabel={t("sales.customer")} partyName={customer?.label ?? null} lines={items ?? []} grandTotal={grandTotal} note={t("sales.draftNote")} />

      {rootError ? <ActionError message={copy(formMessage(rootError))} /> : null}
      {apiErr ? (
        <ActionError
          message={[copy(saveErrorMessage(apiErr.userMessage)), ...apiErr.details.map((d) => `${d.field ? `${d.field}: ` : ""}${d.message}`)].join("\n")}
          requestId={apiErr.requestId}
          className="whitespace-pre-line"
        />
      ) : null}

      <div className="sticky -bottom-4 -mx-4 -mb-4 flex justify-end gap-2 border-t border-[var(--border)] bg-[var(--surface)] px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3">
        <Button variant="ghost" onClick={onClose}>
          {t("orders.cancel")}
        </Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {editing ? t(save.isPending ? "sales.saving" : "sales.saveDraft") : t(save.isPending ? "orders.creating" : "sales.createDraft")}
        </Button>
      </div>
    </form>
  );
}

export function SalesOrderFormDrawer({
  open,
  onOpenChange,
  source = null,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** null = a new, empty order */
  source?: OrderSource | null;
  onSaved: (r: SalesMutationResult) => void;
}) {
  const t = useT();
  const title =
    source?.mode === "edit"
      ? t("sales.editTitle", { order: source.order.so_number ?? "" })
      : t("sales.newOrderTitle");
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent title={title}>
        <OrderForm key={source ? `${source.mode}-${source.order.id}` : "new"} source={source} onClose={() => onOpenChange(false)} onSaved={onSaved} />
      </DrawerContent>
    </Drawer>
  );
}

/* ---------------- tiny debounce ---------------- */
function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = React.useState(value);
  React.useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
