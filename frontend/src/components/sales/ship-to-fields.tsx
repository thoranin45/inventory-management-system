"use client";

import * as React from "react";
import { toast } from "sonner";
import { z } from "zod";

import { AddressFields } from "@/components/ui/address-fields";
import { Button } from "@/components/ui/button";
import { DialogContent } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { ActionError } from "@/components/orders/order-dialog-parts";
import { isApiError } from "@/lib/api/errors";
import { SALES_CHANNELS, shipToInput, type SalesChannel, type ShipTo, type ShipToInput } from "@/lib/api/schemas/sales";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { formMessageText } from "@/lib/master-data-copy";
import { ADDRESS_PART_NAMES, addressFormKeys, flatAddressForm, type AddressPartsValue } from "@/lib/thai-address";
import { cn } from "@/lib/utils";

/**
 * C1: the ship-to of one order (who receives the parcel, where, a note for the
 * courier) and the sales channel. Used by the create form and by "Change
 * ship-to" on the order drawer. The API prints the address from its parts.
 */

export const CHANNEL_LABEL: Record<SalesChannel, MessageKey> = {
  DIRECT: "sales.channelDirect",
  STORE: "sales.channelStore",
  PHONE: "sales.channelPhone",
  LINE: "sales.channelLine",
  FACEBOOK: "sales.channelFacebook",
  OTHER: "sales.channelOther",
};

/** Label key for a channel; anything unknown (an older cached row) reads as DIRECT. */
export function channelLabelKey(channel: string | null | undefined): MessageKey {
  return CHANNEL_LABEL[(channel ?? "DIRECT") as SalesChannel] ?? CHANNEL_LABEL.DIRECT;
}

const inputCls =
  "min-h-11 w-full rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[16px] outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)] min-[768px]:text-[13px]";

export type ShipToForm = Record<string, string>;

export function emptyShipToForm(name = ""): ShipToForm {
  return { name, phone: "", note: "", ...flatAddressForm("address", null) };
}

export function shipToForm(shipTo: ShipTo | null | undefined): ShipToForm {
  return {
    name: shipTo?.name ?? "",
    phone: shipTo?.phone ?? "",
    note: shipTo?.note ?? "",
    ...flatAddressForm("address", shipTo?.address_parts ?? (shipTo?.address ? { line: shipTo.address } : null)),
  };
}

/** Parse the form; field errors keyed like the form ("name", "address_parts.postal_code"). */
export function parseShipTo(form: ShipToForm): { data?: ShipToInput; errors: Record<string, string> } {
  const parsed = shipToInput.safeParse(form);
  if (parsed.success) return { data: parsed.data, errors: {} };
  return { errors: issuesByField(parsed.error) };
}

function issuesByField(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.map(String).join(".");
    if (key && !out[key]) out[key] = issue.message;
  }
  return out;
}

/** Small chip for where an order came from (shown for every channel but DIRECT). */
export function ChannelChip({ channel }: { channel: SalesChannel }) {
  const t = useT();
  return (
    <span className="inline-flex items-center rounded-[6px] bg-[var(--surface-sunken)] px-[6px] py-[1px] text-[11px] font-medium text-[var(--muted)]">
      {t(channelLabelKey(channel))}
    </span>
  );
}

export function ChannelSelect({ value, onChange, id }: { value: SalesChannel; onChange: (v: SalesChannel) => void; id: string }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[12px] font-semibold text-[var(--muted)]">
        {t("sales.channel")}
      </label>
      <Select
        id={id}
        className="h-11"
        value={value}
        onChange={(next) => onChange(next as SalesChannel)}
        options={SALES_CHANNELS.map((c) => ({ value: c, label: t(CHANNEL_LABEL[c]) }))}
      />
    </div>
  );
}

export function ShipToFields({
  idPrefix,
  value,
  errors,
  onChange,
}: {
  idPrefix: string;
  value: ShipToForm;
  errors: Record<string, string>;
  onChange: (next: ShipToForm) => void;
}) {
  const t = useT();
  const keys = addressFormKeys("address");
  const parts = Object.fromEntries(ADDRESS_PART_NAMES.map((n) => [n, value[keys[n]] ?? ""])) as AddressPartsValue;
  const partErrors = Object.fromEntries(
    ADDRESS_PART_NAMES.filter((n) => errors[keys[n]]).map((n) => [n, formMessageText(t, errors[keys[n]])]),
  );
  const set = (name: string, v: string) => onChange({ ...value, [name]: v });
  const text = (name: "name" | "phone" | "note", label: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="flex flex-col gap-1" htmlFor={`${idPrefix}-${name}`}>
      <span className="text-[12px] font-semibold text-[var(--muted)]">
        {label}
        {name === "name" ? <span className="text-[var(--danger)]"> *</span> : null}
      </span>
      <input
        id={`${idPrefix}-${name}`}
        className={cn(inputCls, errors[name] && "border-[var(--danger)]")}
        autoComplete="off"
        aria-invalid={!!errors[name]}
        value={value[name] ?? ""}
        onChange={(e) => set(name, e.currentTarget.value)}
        {...extra}
      />
      {errors[name] ? <span className="text-[11px] text-[var(--danger)]">{formMessageText(t, errors[name])}</span> : null}
    </label>
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 min-[560px]:grid-cols-2">
        {text("name", t("sales.shipToName"))}
        {text("phone", t("sales.shipToPhone"), { type: "tel", inputMode: "tel" })}
      </div>
      <AddressFields
        idPrefix={`${idPrefix}-address`}
        legend={t("sales.shipToAddress")}
        value={parts}
        errors={partErrors}
        onChange={(next) => {
          const out = { ...value };
          for (const n of ADDRESS_PART_NAMES) out[keys[n]] = next[n];
          onChange(out);
        }}
      />
      {text("note", t("sales.shipToNote"), { placeholder: t("sales.shipToNoteHint") })}
    </div>
  );
}

/** Read-only ship-to block for the order drawer. */
export function ShipToSummary({ shipTo }: { shipTo: ShipTo | null | undefined }) {
  const t = useT();
  if (!shipTo || (!shipTo.name && !shipTo.address && !shipTo.phone)) {
    return <span className="text-[var(--faint)]">{t("sales.shipToNone")}</span>;
  }
  return (
    <span className="flex flex-col gap-[2px] text-[13px]">
      <span className="font-medium">{shipTo.name ?? "—"}</span>
      {shipTo.phone ? <span className="mono text-[12px] text-[var(--muted)]">{shipTo.phone}</span> : null}
      {shipTo.address ? <span className="text-[var(--muted)]">{shipTo.address}</span> : null}
      {shipTo.note ? (
        <span className="text-[12px]">
          {t("sales.shipToNote")}: {shipTo.note}
        </span>
      ) : null}
      {shipTo.source === "customer" ? (
        <span className="text-[11.5px] text-[var(--faint)]">{t("sales.shipToFromCustomer")}</span>
      ) : null}
    </span>
  );
}

/** "Change ship-to" dialog (admin, until the order ships). */
export function ShipToDialog({
  orderId,
  shipTo,
  onClose,
  save,
}: {
  orderId: number;
  shipTo: ShipTo | null | undefined;
  onClose: () => void;
  save: { mutateAsync(args: { id: number; shipTo: ShipToInput }): Promise<unknown>; isPending: boolean };
}) {
  const t = useT();
  const [form, setForm] = React.useState<ShipToForm>(() => shipToForm(shipTo));
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [failure, setFailure] = React.useState<{ message: string; requestId?: string } | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFailure(null);
    const { data, errors: found } = parseShipTo(form);
    setErrors(found);
    if (!data) return;
    try {
      await save.mutateAsync({ id: orderId, shipTo: data });
      toast.success(t("sales.shipToSaved"));
      onClose();
    } catch (error) {
      setFailure({
        message: isApiError(error) ? error.userMessage : t("common.somethingWrong"),
        requestId: isApiError(error) ? error.requestId : undefined,
      });
    }
  };
  return (
    <DialogContent title={t("sales.shipToEditTitle")} description={t("sales.shipToEditBody")} className="w-[min(640px,94vw)]">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <ShipToFields
          idPrefix="so-ship-to-edit"
          value={form}
          errors={errors}
          onChange={(next) => {
            setForm(next);
            setErrors({});
          }}
        />
        {failure ? <ActionError message={failure.message} requestId={failure.requestId} /> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("orders.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {save.isPending ? t("sales.saving") : t("sales.shipToSave")}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}
