"use client";

import {
  customerInput,
  CUSTOMER_SORT_FIELDS,
  type CustomerInput,
  type CustomerRow,
} from "@/lib/api/schemas/master-data";
import {
  useCreateCustomer,
  useCustomers,
  useDeleteCustomer,
  useUpdateCustomer,
} from "@/lib/query/master-data";
import * as React from "react";
import { Lock, MessageCircle, UserRound } from "lucide-react";

import { useT, type I18nValue } from "@/lib/i18n/client";
import { formatTaxId } from "@/lib/thai-tax-id";
import { flatAddressForm } from "@/lib/thai-address";
import { isAdmin } from "@/lib/auth/permissions";
import { CustomerLinePanel } from "@/components/integrations/customer-line";
import { businessToday } from "@/lib/business-date";
import { isZero } from "@/lib/decimal";
import { useArAging } from "@/lib/query/payments";
import { useCompanyProfile } from "@/lib/query/company-profile";
import { useSession } from "@/components/session-provider";
import { InitialsAvatar } from "@/components/ui/initials-avatar";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { MasterDataScreen, type MasterDataConfig } from "./master-data-screen";

interface CustomerExtras {
  /** customer id -> unpaid invoice balance today (admins only; null hides the column) */
  outstanding: Map<number, string> | null;
  /** the company's default credit term, for customers without their own */
  defaultCreditDays?: number;
}

const isPerson = (v: Record<string, string>) => v.customer_type === "INDIVIDUAL";

function PersonChip({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--surface-sunken)] px-[6px] py-[1px] text-[11px] font-medium text-[var(--muted)]">
      <UserRound aria-hidden className="h-3 w-3" />
      {label}
    </span>
  );
}

/** I2: the person linked LINE, so documents can be sent there. */
function LineChip({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--success-subtle)] px-[6px] py-[1px] text-[11px] font-medium text-[var(--success)]">
      <MessageCircle aria-hidden className="h-3 w-3" />
      {label}
    </span>
  );
}

/** C1 (PDPA): warehouse staff do not get a person's contact details. */
function HiddenNote({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1 text-[12px] text-[var(--faint)]">
      <Lock aria-hidden className="h-3 w-3" />
      {label}
    </span>
  );
}

const makeCfg = (t: I18nValue["t"], extras: CustomerExtras): MasterDataConfig<CustomerRow, CustomerInput> => ({
  resource: "customer",
  noun: t("masterData.customerNoun"),
  items: t("masterData.customerItems"),
  title: t("masterData.customersTitle"),
  subtitle: (total) =>
    total === undefined
      ? t("masterData.customersSubtitle")
      : t(total === 1 ? "masterData.customerCountOne" : "masterData.customerCountMany", { n: total }),
  searchPlaceholder: t("masterData.customerSearch"),
  sortFields: CUSTOMER_SORT_FIELDS,
  schema: customerInput,
  fields: [
    // C1: a company or a person (retail, e.g. through LINE OA or Facebook)
    {
      name: "customer_type",
      label: t("masterData.customerType"),
      kind: "choice",
      options: [
        { value: "JURISTIC", label: t("masterData.typeJuristic"), hint: t("masterData.typeJuristicHint") },
        { value: "INDIVIDUAL", label: t("masterData.typeIndividual"), hint: t("masterData.typeIndividualHint") },
      ],
    },
    { name: "customer_name", label: t("masterData.customerName"), required: true, autoComplete: "off" },
    {
      name: "pdpa_notice",
      label: t("masterData.pdpaTitle"),
      hint: t("masterData.pdpaBody"),
      kind: "notice",
      showWhen: isPerson,
    },
    { name: "phone", label: t("masterData.phone"), kind: "tel", autoComplete: "off" },
    { name: "email", label: t("masterData.email"), kind: "email", autoComplete: "off" },
    { name: "line_id", label: t("masterData.lineId"), autoComplete: "off", hint: t("masterData.lineIdHint") },
    { name: "facebook", label: t("masterData.facebook"), autoComplete: "off", hint: t("masterData.facebookHint") },
    { name: "address", label: t("masterData.address"), kind: "address" },
    // F0b: billing / tax data, all optional (used by quotations and invoices later)
    { name: "tax_id", label: t("finance.taxId"), inputMode: "numeric", autoComplete: "off", hint: t("finance.taxIdHint") },
    {
      name: "branch_code",
      label: t("finance.branchCode"),
      inputMode: "numeric",
      autoComplete: "off",
      hint: t("finance.branchCodeHint"),
      showWhen: (v) => !isPerson(v),
    },
    { name: "billing_address", label: t("finance.billingAddress"), kind: "address", hint: t("finance.billingAddressHint") },
    { name: "credit_term_days", label: t("finance.creditTermDays"), inputMode: "numeric", autoComplete: "off", hint: t("finance.creditTermHint") },
  ],
  emptyForm: {
    customer_type: "JURISTIC",
    customer_name: "",
    line_id: "",
    facebook: "",
    phone: "",
    email: "",
    ...flatAddressForm("address", null),
    tax_id: "",
    branch_code: "",
    ...flatAddressForm("billing_address", null),
    credit_term_days: "",
  },
  toForm: (r) => ({
    customer_type: r.customer_type,
    customer_name: r.customer_name,
    line_id: r.line_id ?? "",
    facebook: r.facebook ?? "",
    phone: r.phone ?? "",
    email: r.email ?? "",
    ...flatAddressForm("address", r.address_parts ?? (r.address ? { line: r.address } : null)),
    tax_id: r.tax_id ?? "",
    branch_code: r.branch_code ?? "",
    ...flatAddressForm("billing_address", r.billing_address_parts ?? (r.billing_address ? { line: r.billing_address } : null)),
    credit_term_days: r.credit_term_days === null || r.credit_term_days === undefined ? "" : String(r.credit_term_days),
  }),
  rowId: (r) => r.id,
  rowName: (r) => r.customer_name,
  deleteBody: () => t("masterData.customerDeleteBody"),
  columns: [
    {
      key: "name",
      header: t("masterData.colCustomer"),
      sortField: "customer_name",
      cell: (r) => (
        <span className="flex min-w-0 items-center gap-[10px]">
          <InitialsAvatar name={r.customer_name} />
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-x-2 font-medium">
              {r.customer_name}
              {r.customer_type === "INDIVIDUAL" ? <PersonChip label={t("masterData.typeIndividualShort")} /> : null}
              {r.line_status === "LINKED" ? <LineChip label={t("integrations.lineLinkedChip")} /> : null}
              {r.messenger_status === "LINKED" ? <LineChip label={t("integrations.messengerLinkedChip")} /> : null}
            </span>
            {r.tax_id ? <span className="mono block text-[11px] text-[var(--faint)]">{formatTaxId(r.tax_id)}</span> : null}
          </span>
        </span>
      ),
    },
    {
      key: "contact",
      header: t("masterData.colContactInfo"),
      cell: (r) =>
        r.personal_data_hidden ? (
          <HiddenNote label={t("masterData.personalHidden")} />
        ) : r.phone || r.email || r.line_id || r.facebook ? (
          <span className="block min-w-0 text-[var(--muted)]">
            {r.phone ? <span className="mono block">{r.phone}</span> : null}
            {r.email ? <span className="block break-all text-[11.5px]">{r.email}</span> : null}
            {r.line_id ? <span className="block text-[11.5px]">LINE: {r.line_id}</span> : null}
            {r.facebook ? <span className="block text-[11.5px]">Facebook: {r.facebook}</span> : null}
          </span>
        ) : (
          <span className="text-[var(--faint)]">—</span>
        ),
    },
    {
      key: "credit",
      header: t("masterData.colCreditTerm"),
      secondary: true,
      cell: (r) => {
        const own = r.credit_term_days;
        const days = own ?? extras.defaultCreditDays;
        const text = days === undefined ? "—" : days === 0 ? t("masterData.creditCash") : t("masterData.creditDays", { n: days });
        return (
          <span className="block">
            <span className="tnum">{text}</span>
            {own === null || own === undefined ? (
              <span className="block text-[11px] text-[var(--faint)]">{t("masterData.creditDefault")}</span>
            ) : null}
          </span>
        );
      },
    },
    ...(extras.outstanding
      ? [
          {
            key: "outstanding",
            header: t("masterData.colOutstanding"),
            align: "right" as const,
            cell: (r: CustomerRow) => {
              const owed = extras.outstanding?.get(r.id);
              return owed ? <MoneyDisplay value={owed} className="font-medium" /> : <span className="text-[var(--faint)]">—</span>;
            },
          },
        ]
      : []),
    {
      key: "address",
      header: t("masterData.address"),
      secondary: true,
      cell: (r) =>
        r.personal_data_hidden ? (
          <span className="text-[var(--faint)]">—</span>
        ) : (
          <span className="text-[var(--muted)] line-clamp-2">{r.address || "—"}</span>
        ),
    },
  ],
  card: (r) => ({
    title: r.customer_name,
    badge: r.customer_type === "INDIVIDUAL" ? <PersonChip label={t("masterData.typeIndividualShort")} /> : undefined,
    meta: r.personal_data_hidden ? (
      <HiddenNote label={t("masterData.personalHidden")} />
    ) : (
      <>
        <span className="mono">{r.phone || t("masterData.noPhone")}</span>
        <span className="break-all">{r.email || t("masterData.noEmail")}</span>
        {r.line_id ? <span>LINE: {r.line_id}</span> : null}
      </>
    ),
  }),
  editExtra: (r) => <CustomerLinePanel customerId={r.id} customerName={r.customer_name} />,
  useList: useCustomers,
  useCreate: useCreateCustomer,
  useUpdate: useUpdateCustomer,
  useDelete: useDeleteCustomer,
});

export function CustomersView() {
  const t = useT();
  const { user } = useSession();
  const admin = isAdmin(user.role);
  // UI pack 3: what each customer owes today, from the AR aging report (admins only)
  const aging = useArAging(businessToday(), admin);
  const profile = useCompanyProfile();
  const outstanding = React.useMemo(() => {
    if (!admin) return null;
    const map = new Map<number, string>();
    for (const row of aging.data?.rows ?? []) if (!isZero(row.total)) map.set(row.customer_id, row.total);
    return map;
  }, [admin, aging.data]);
  const defaultCreditDays = profile.data?.default_credit_days;
  const cfg = React.useMemo(() => makeCfg(t, { outstanding, defaultCreditDays }), [t, outstanding, defaultCreditDays]);
  return <MasterDataScreen cfg={cfg} />;
}
