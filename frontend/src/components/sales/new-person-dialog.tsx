"use client";

import * as React from "react";

import { customerInput, type CustomerRow } from "@/lib/api/schemas/master-data";
import { isApiError } from "@/lib/api/errors";
import { useT } from "@/lib/i18n/client";
import { formMessageText, masterDataErrorText } from "@/lib/master-data-copy";
import { useCreateCustomer } from "@/lib/query/master-data";
import { splitThaiAddress } from "@/lib/split-thai-address";
import { flatAddressForm } from "@/lib/thai-address";
import { detailInputCls, Labelled, SaveDialog } from "./order-details";

/** What a chat or a phone call tells about a person who buys for the first time. */
export interface PersonForm {
  name: string;
  phone: string;
  address: string;
}

/** Add a customer (a person) without leaving the order. A company, with its tax details, is added on the customers page. */
export function NewPersonDialog({ start, onSaved, onClose }: { start: PersonForm; onSaved: (customer: CustomerRow) => void; onClose: () => void }) {
  const t = useT();
  const create = useCreateCustomer();
  const [value, setValue] = React.useState(start);
  const [error, setError] = React.useState<string>();
  const field = (name: keyof PersonForm) => ({
    id: `new-person-${name}`,
    value: value[name],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setValue({ ...value, [name]: e.currentTarget.value }),
  });
  const save = async () => {
    const parsed = customerInput.safeParse({
      customer_name: value.name, phone: value.phone, customer_type: "INDIVIDUAL",
      ...flatAddressForm("address", await splitThaiAddress(value.address)),
    });
    setError(parsed.success ? undefined : formMessageText(t, parsed.error.issues[0].message));
    if (!parsed.success) return false;
    try {
      onSaved(await create.mutateAsync(parsed.data));
    } catch (failure) {
      if (!isApiError(failure)) throw failure;
      setError(masterDataErrorText(t, failure.userMessage, failure.userMessage));
      return false;
    }
  };
  return (
    <SaveDialog title={t("sales.addPerson")} description={t("sales.addPersonBody")} pending={create.isPending} onSave={save} onClose={onClose}>
      <Labelled id="new-person-name" label={t("sales.personName")}>
        <input {...field("name")} className={detailInputCls} autoComplete="off" autoFocus maxLength={255} aria-invalid={!!error} />
      </Labelled>
      <Labelled id="new-person-phone" label={t("sales.personPhone")}>
        <input {...field("phone")} className={detailInputCls} autoComplete="off" inputMode="tel" maxLength={50} />
      </Labelled>
      <Labelled id="new-person-address" label={t("sales.personAddress")} hint={t("sales.personAddressHint")}>
        <input {...field("address")} className={detailInputCls} autoComplete="off" maxLength={500} />
      </Labelled>
      {error ? <p role="alert" className="text-[12px] text-[var(--danger)]">{error}</p> : null}
    </SaveDialog>
  );
}
