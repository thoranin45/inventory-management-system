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
import { Plus, Trash2, UserPlus } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxItem } from "@/components/ui/combobox";
import { Dialog } from "@/components/ui/dialog";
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
  decimalInput,
  type CustomerRow,
  type OrderDetails,
  type SalesChannel,
  type SalesMutationResult,
  type SalesOrderDetail,
} from "@/lib/api/schemas/sales";
import type { ChatOrderDetail } from "@/lib/api/schemas/chat-orders";
import { baseQuantity, toApiLine, toFormUnit } from "@/lib/api/schemas/units";
import { cn } from "@/lib/utils";
import { buyerInput, ChatBuyer, startBuyer, type Buyer } from "./chat-buyer";
import { NewPersonDialog } from "./new-person-dialog";
import { detailInputCls, detailsOf, Labelled, NO_DETAILS, OrderDetailsFields } from "./order-details";
import { ChannelSelect, emptyShipToForm, parseShipTo, ShipToFields, shipToForm, type ShipToForm } from "./ship-to-fields";

// C1: channel, ship-to and details live beside the react-hook-form values and join them on submit.
// customer_id: null for a customer who is made with the order of a chat.
const orderLinesInput = z.object({ customer_id: createSalesOrderInput.shape.customer_id.nullable(), items: createSalesOrderInput.shape.items });
type FormValues = z.infer<typeof orderLinesInput>;
const feeInput = decimalInput(2, "Delivery fee");

/** The order a form starts from: a draft to write again, or any order to order the same once more. */
export interface OrderSource {
  mode: "edit" | "repeat";
  order: SalesOrderDetail;
  productOf: (id: number) => { name: string; sku: string };
}
/** An order a customer wrote in a chat. */
interface ChatSource {
  mode: "chat";
  chat: ChatOrderDetail;
}

interface FormStart {
  customer: ComboboxItem | null;
  channel: SalesChannel;
  details: OrderDetails;
  /** null = ships to the customer's own address */
  shipTo: ShipToForm | null;
  deliveryFee: string;
  lines: FormValues["items"];
  /** beside each line: the product as the search box shows it, and the customer's own words */
  picked: Picked[];
}
interface Picked {
  product: ComboboxItem | null;
  written?: string;
}

const NOTHING_PICKED: Picked = { product: null };

/**
 * The PO number and the promised date belong to one order, so a repeat starts
 * without them. A ship-to that was only a copy of the customer's details is
 * copied again; one typed for the order is kept.
 */
function startFrom(source: OrderSource | ChatSource | null, t: ReturnType<typeof useT>): FormStart {
  const empty: FormStart = { customer: null, channel: "DIRECT", details: NO_DETAILS, shipTo: null, deliveryFee: "", lines: [{ ...EMPTY_LINE }], picked: [] };
  if (!source) return empty;
  if (source.mode === "chat") return { ...empty, ...startFromChat(source.chat) };
  const { order, mode, productOf } = source;
  const details = detailsOf(order);
  return {
    ...empty,
    customer: order.customer_id != null ? { id: order.customer_id, label: order.customer_name ?? t("sales.customerRef", { id: order.customer_id }) } : null,
    channel: order.sales_channel,
    details: mode === "edit" ? details : { ...NO_DETAILS, notes: details.notes },
    shipTo: order.ship_to && order.ship_to.matches_customer === false ? shipToForm(order.ship_to) : null,
    deliveryFee: order.delivery_fee ?? "",
    lines: order.items.map((i) => ({ product_id: i.product_id, ...toFormUnit(i), unit_price: roundHalfUp(i.unit_price, 2) })),
    picked: order.items.map((i) => {
      const { name, sku } = productOf(i.product_id);
      return { product: { id: i.product_id, label: name, sublabel: sku || undefined } };
    }),
  };
}

/**
 * The guesses are only a start. An address written in the chat is where this order goes, whoever the
 * customer is, and the customer's note goes with it. Without one the note is kept in our own notes.
 */
function startFromChat(chat: ChatOrderDetail): Partial<FormStart> {
  const { phone, address, address_parts, note, customer, guesses } = chat;
  const name = chat.sender_name ?? chat.line_name;
  return {
    customer: customer ? { id: customer.id, label: customer.customer_name } : null,
    channel: chat.channel,
    shipTo: address ? shipToForm({ name: name ?? customer?.customer_name ?? "", phone, address, address_parts, note }) : null,
    ...(note && !address ? { details: { ...NO_DETAILS, notes: note } } : {}),
    ...(guesses.length
      ? {
          lines: guesses.map((g) => ({
            product_id: g.product_id ?? 0, quantity: g.quantity ?? "", unit_price: g.unit_price ?? "", unit_id: g.unit_id, unit_factor: g.unit_factor,
          })),
          picked: guesses.map((g) => ({
            product: g.product_id ? { id: g.product_id, label: g.product_name ?? "", sublabel: g.sku ?? undefined } : null,
            written: g.written,
          })),
        }
      : {}),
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
  onNew,
  hint,
  error,
}: {
  value: ComboboxItem | null;
  onPick: (item: ComboboxItem | null, customer?: CustomerRow) => void;
  /** a new customer is made with the order, not before it */
  onNew?: () => void;
  hint?: string;
  error?: string;
}) {
  const t = useT();
  const [adding, setAdding] = React.useState(false);
  const [term, setTerm] = React.useState("");
  const debounced = useDebounced(term, 250);
  const { data, isFetching } = useCustomerSearch(debounced);
  const items: ComboboxItem[] = (data ?? []).map((c) => ({
    id: c.id,
    label: c.customer_name,
    sublabel: [c.phone, c.email].filter(Boolean).join(" · ") || undefined,
  }));
  return (
    <div className="flex flex-col gap-1">
      <Field label={t("sales.customer")} error={error} htmlFor="so-customer">
        <Combobox
          id="so-customer"
          ariaLabel={t("sales.searchCustomers")}
          value={value}
          onChange={(item) => onPick(item, data?.find((c) => c.id === item?.id))}
          onSearch={setTerm}
          items={items}
          loading={isFetching}
          placeholder={t("sales.searchCustomersPlaceholder")}
          emptyText={t("sales.noCustomers")}
        />
      </Field>
      {hint ? <span className="text-[12px] text-[var(--muted)]">{hint}</span> : null}
      {value && !onNew ? null : (
        <Button variant="ghost" size="sm" className="self-start" onClick={onNew ?? (() => setAdding(true))}>
          <UserPlus aria-hidden className="h-4 w-4" />
          {t(value ? "chatOrders.newInstead" : "sales.addPerson")}
        </Button>
      )}
      <Dialog open={adding} onOpenChange={setAdding}>
        <NewPersonDialog onClose={() => setAdding(false)} onSaved={(c) => onPick({ id: c.id, label: c.customer_name })} />
      </Dialog>
    </div>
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
  picked,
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
  picked: Picked;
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
        {picked.written ? <p className="text-[12.5px] text-[var(--muted)]">{t("chatOrders.written", { text: picked.written })}</p> : null}
        <Field label={t("orders.product")} error={errors.product_id} htmlFor={`so-line-${index}-product`}>
          <Combobox
            id={`so-line-${index}-product`}
            ariaLabel={t("orders.searchProductsForLine", { n })}
            value={picked.product}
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
const GUESSED_BY = { LINE: "chatOrders.guessLine", FACEBOOK: "chatOrders.guessFacebook", BEFORE: "chatOrders.guessBefore", PHONE: "chatOrders.guessPhone" } as const;

export function OrderForm({ source, onClose, onSaved }: { source: OrderSource | ChatSource | null; onClose: () => void; onSaved: (r: SalesMutationResult) => void }) {
  const t = useT();
  const [start] = React.useState(() => startFrom(source, t));
  const editing = source?.mode === "edit";
  const chat = source?.mode === "chat" ? source.chat : null;
  const [buyer, setBuyer] = React.useState<Buyer | null>(() => chat && startBuyer(chat));
  const [nameMissing, setNameMissing] = React.useState(false);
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
    defaultValues: { customer_id: buyer?.isNew ? null : (start.customer?.id ?? 0), items: start.lines },
    mode: "onBlur",
  });
  const { fields, append, remove } = useFieldArray({ control, name: "items" });
  const save = useSaveSalesOrder(source?.mode === "edit" ? source.order.id : chat ? { chatOrder: chat.id } : null);
  const listPrice = useListPriceFill();

  const [customer, setCustomer] = React.useState(start.customer);
  const [picked, setPicked] = React.useState(start.picked);
  const [details, setDetails] = React.useState(start.details);
  // C1
  const [channel, setChannel] = React.useState<SalesChannel>(start.channel);
  const [shipElsewhere, setShipElsewhere] = React.useState(!!start.shipTo);
  const [shipForm, setShipForm] = React.useState<ShipToForm>(() => start.shipTo ?? emptyShipToForm());
  const [shipErrors, setShipErrors] = React.useState<Record<string, string>>({});
  const [deliveryFee, setDeliveryFee] = React.useState(start.deliveryFee);
  const fee = deliveryFee.trim();
  const feeOk = fee === "" || feeInput.safeParse(fee).success;

  const items = useWatch({ control, name: "items" });
  const grandTotal = sumDecimals(
    [...(items ?? []).map((it) => lineTotalPreview(it?.quantity, it?.unit_price)), fee && feeOk ? fee : "0"],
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

  const changeBuyer = (next: Buyer) => {
    setBuyer(next);
    setNameMissing(false);
    if (next.isNew !== buyer?.isNew) setValue("customer_id", next.isNew ? null : (next.known?.id ?? 0));
  };
  const pickCustomer = (item: ComboboxItem | null, row?: CustomerRow) => {
    // whose account it is was said of the one before
    if (buyer) setBuyer({ ...buyer, known: row ?? null, link: false });
    // the address an order started with was for its own customer
    if (!chat && start.shipTo && item && item.id !== customer?.id) setShipElsewhere(false);
    setCustomer(item);
    setValue("customer_id", item?.id ?? 0, { shouldValidate: true });
  };
  const pickProduct = (index: number, item: ComboboxItem | null) => {
    setPicked((all) => fields.map((_, n) => (n === index ? { ...all[n], product: item } : (all[n] ?? NOTHING_PICKED))));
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
  const onSubmit = ({ customer_id, ...values }: FormValues) => {
    if (buyer?.isNew && !buyer.name.trim()) {
      setNameMissing(true);
      document.getElementById("so-buyer-name")?.focus();
      return;
    }
    let shipTo;
    if (shipElsewhere) {
      const parsed = parseShipTo(shipForm);
      setShipErrors(parsed.errors);
      if (!parsed.data) return;
      shipTo = parsed.data;
    }
    if (!feeOk) {
      document.getElementById("so-delivery-fee")?.focus();
      return;
    }
    // DIRECT and "the customer's details" are the API defaults: the request then stays as it always was.
    const told = Object.fromEntries(Object.entries(details).filter(([, v]) => v.trim() !== ""));
    const who = chat && buyer ? buyerInput(buyer, customer_id, chat, shipElsewhere ? shipForm : null, shipTo) : { customer_id: customer_id ?? 0 };
    save.mutate({ ...who, items: values.items.map(toApiLine), ...told, ...(channel !== "DIRECT" ? { sales_channel: channel } : {}), ...(shipTo ? { ship_to: shipTo } : {}), ...(fee ? { delivery_fee: fee } : {}) }, {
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
  const customerField = (
    <CustomerField
      value={customer}
      onPick={pickCustomer}
      onNew={buyer ? () => changeBuyer({ ...buyer, isNew: true, link: true }) : undefined}
      hint={chat?.customer && customer?.id === chat.customer.id ? t(GUESSED_BY[chat.customer.why]) : undefined}
      error={errors.customer_id?.message}
    />
  );

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="wc-form flex flex-col gap-4">
      {source?.mode === "repeat" ? (
        <p className="rounded-[var(--r-md)] bg-[var(--accent-subtle)] p-3 text-[13px]">{t("sales.repeatNote", { order: source.order.so_number ?? "" })}</p>
      ) : null}
      {chat && buyer ? (
        <ChatBuyer chat={chat} buyer={buyer} onChange={changeBuyer} shipTo={shipElsewhere ? shipForm : null} nameMissing={nameMissing}>
          {customerField}
        </ChatBuyer>
      ) : (
        customerField
      )}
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
              setPicked((all) => fields.map((_, n) => all[n] ?? NOTHING_PICKED).filter((_, n) => n !== i));
            }}
            canRemove={fields.length > 1}
            picked={picked[i] ?? NOTHING_PICKED}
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

      <Labelled id="so-delivery-fee" label={t("sales.deliveryFee")} hint={feeOk ? t("sales.deliveryFeeHint") : undefined}>
        <input
          id="so-delivery-fee"
          inputMode="decimal"
          autoComplete="off"
          aria-invalid={!feeOk}
          aria-describedby={feeOk ? undefined : "so-delivery-fee-error"}
          className={cn(detailInputCls, "tnum max-w-[180px]", !feeOk && "border-[var(--danger)]")}
          value={deliveryFee}
          onChange={(e) => setDeliveryFee(e.currentTarget.value)}
        />
        {feeOk ? null : (
          <span id="so-delivery-fee-error" className="text-[12px] text-[var(--danger)]">
            {t("sales.deliveryFeeWrong")}
          </span>
        )}
      </Labelled>

      {/* D-R5-1: an inline summary, not a review step */}
      <OrderSummary partyLabel={t("sales.customer")} partyName={buyer?.isNew ? buyer.name.trim() || null : (customer?.label ?? null)} lines={items ?? []} grandTotal={grandTotal} note={t("sales.draftNote")} />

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
