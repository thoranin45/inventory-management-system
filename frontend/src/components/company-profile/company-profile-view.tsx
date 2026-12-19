"use client";

import * as React from "react";
import { ImageUp, Languages, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { z } from "zod";

import { useSession } from "@/components/session-provider";
import { AddressFields } from "@/components/ui/address-fields";
import { Button } from "@/components/ui/button";
import { LocalDate } from "@/components/ui/local-date";
import { PageHeader } from "@/components/ui/page-header";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Banner, ErrorState, LoadingState } from "@/components/ui/states";
import { PromptPayPanel } from "./promptpay-panel";
import { isApiError } from "@/lib/api/errors";
import {
  companyProfileInput,
  companyProfileToForm,
  type CompanyProfile,
  type CompanyProfileForm,
} from "@/lib/api/schemas/company-profile";
import { canShowAction } from "@/lib/auth/permissions";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { formMessageText } from "@/lib/master-data-copy";
import {
  companyLogoUrl,
  useCompanyProfile,
  useDeleteCompanyLogo,
  useUpdateCompanyProfile,
  useUploadCompanyLogo,
} from "@/lib/query/company-profile";
import {
  ADDRESS_PART_NAMES,
  englishAreaNames,
  type AddressPartName,
  type AddressPartsValue,
} from "@/lib/thai-address";

/**
 * F0b: the seller's company profile. Admins edit it; other roles see it read
 * only. It is printed on quotations, invoices and receipts in later phases.
 * VAT is OFF by default: the business is not VAT-registered (Owner, 26 Nov).
 */

const inputCls =
  "min-h-11 w-full rounded-[var(--r-sm)] border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[13px] outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[var(--focus)] disabled:opacity-70";

type TextKey = Exclude<
  keyof CompanyProfileForm,
  "vat_registered" | "prices_include_vat" | "address_th_parts" | "address_en_parts" | "promptpay_id"
>;

interface TextField {
  name: TextKey;
  label: MessageKey;
  kind?: "textarea" | "email" | "tel";
  hint?: MessageKey;
  numeric?: boolean;
}

const SELLER_FIELDS: TextField[] = [
  { name: "legal_name_th", label: "finance.legalNameTh" },
  { name: "legal_name_en", label: "finance.legalNameEn" },
  { name: "tax_id", label: "finance.taxId", hint: "finance.taxIdHint", numeric: true },
  { name: "branch_code", label: "finance.branchCode", hint: "finance.branchCodeHint", numeric: true },
  { name: "phone", label: "masterData.phone", kind: "tel" },
  { name: "email", label: "masterData.email", kind: "email" },
];

function fieldErrors(err: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of err.issues) {
    // Nested paths ("address_th_parts.postal_code") match the API's error fields.
    const key = issue.path.map(String).join(".");
    if (key && !out[key]) out[key] = issue.message;
  }
  return out;
}

/* ------------------------------------------------------------------ logo === */

const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"];
const LOGO_MAX_BYTES = 2 * 1024 * 1024;

function LogoPanel({ profile, canEdit }: { profile: CompanyProfile; canEdit: boolean }) {
  const t = useT();
  const upload = useUploadCompanyLogo();
  const remove = useDeleteCompanyLogo();
  const fileRef = React.useRef<HTMLInputElement>(null);
  const [error, setError] = React.useState<string | null>(null);
  const logo = profile.logo ?? null;
  const busy = upload.isPending || remove.isPending;

  const onFile = async (file: File | undefined) => {
    setError(null);
    if (!file) return;
    if (!LOGO_TYPES.includes(file.type)) return setError(t("finance.errLogoType"));
    if (file.size > LOGO_MAX_BYTES) return setError(t("finance.errLogoTooLarge"));
    try {
      await upload.mutateAsync(file);
      toast.success(t("finance.logoSaved"));
    } catch (e) {
      setError(isApiError(e) ? e.userMessage : t("common.somethingWrong"));
    }
  };

  const onRemove = async () => {
    setError(null);
    try {
      await remove.mutateAsync();
      toast.success(t("finance.logoRemoved"));
    } catch (e) {
      setError(isApiError(e) ? e.userMessage : t("common.somethingWrong"));
    }
  };

  const name = profile.legal_name_th || profile.legal_name_en || "—";
  return (
    <Panel>
      <PanelHead title={t("finance.logoSection")} />
      <PanelBody className="flex flex-col gap-4 md:flex-row md:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <p className="text-[12px] text-[var(--muted)]">{t("finance.logoHint")}</p>
          {logo ? (
            <div className="flex items-center gap-3">
              <span className="flex h-[72px] w-[200px] flex-none items-center justify-center rounded-[var(--r-sm)] border border-[var(--border)] bg-white p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={companyLogoUrl(logo.updated_at)}
                  alt={t("finance.logoAlt")}
                  className="max-h-full max-w-full object-contain"
                />
              </span>
              <span className="tnum text-[12px] text-[var(--faint)]">
                {t("finance.logoSize", { w: logo.width, h: logo.height })}
              </span>
            </div>
          ) : (
            <p className="text-[13px] text-[var(--faint)]">{t("finance.logoNone")}</p>
          )}
          {canEdit ? (
            <div className="flex flex-wrap gap-2">
              <input
                ref={fileRef}
                type="file"
                accept={LOGO_TYPES.join(",")}
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                onChange={(e) => {
                  void onFile(e.currentTarget.files?.[0]);
                  e.currentTarget.value = "";
                }}
              />
              <Button type="button" variant="secondary" disabled={busy} onClick={() => fileRef.current?.click()}>
                <ImageUp size={15} aria-hidden="true" />
                {upload.isPending ? t("finance.logoUploading") : logo ? t("finance.logoReplace") : t("finance.logoUpload")}
              </Button>
              {logo ? (
                <Button type="button" variant="ghost" disabled={busy} onClick={() => void onRemove()}>
                  <Trash2 size={15} aria-hidden="true" />
                  {t("finance.logoRemove")}
                </Button>
              ) : null}
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-[12px] text-[var(--danger)]">
              {error}
            </p>
          ) : null}
        </div>
        {/* How the seller block starts on a printed document (PDF: logo box 45 x 16 mm). */}
        <figure className="flex w-full max-w-[300px] flex-none flex-col gap-1">
          <figcaption className="text-[11px] font-semibold text-[var(--faint)]">{t("finance.logoPrintPreview")}</figcaption>
          <div className="rounded-[var(--r-sm)] border border-[var(--border)] bg-white p-3 text-[#111]" aria-hidden="true">
            {logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={companyLogoUrl(logo.updated_at)} alt="" className="mb-1 max-h-[40px] max-w-[112px] object-contain object-left" />
            ) : null}
            <span className="block text-[13px] font-semibold">{name}</span>
            {profile.address_th ? <span className="block text-[11px] text-[#555]">{profile.address_th}</span> : null}
          </div>
        </figure>
      </PanelBody>
    </Panel>
  );
}

function ProfileForm({ profile, canEdit }: { profile: CompanyProfile; canEdit: boolean }) {
  const t = useT();
  const update = useUpdateCompanyProfile();
  const [values, setValues] = React.useState<CompanyProfileForm>(() => companyProfileToForm(profile));
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [formError, setFormError] = React.useState<{ message: string; requestId?: string } | null>(null);

  const set = <K extends keyof CompanyProfileForm>(name: K, v: CompanyProfileForm[K]) => {
    setValues((s) => ({ ...s, [name]: v }));
    setErrors((e) => (e[name] ? { ...e, [name]: "" } : e));
  };

  const [filling, setFilling] = React.useState(false);
  const setAddress = (key: "address_th_parts" | "address_en_parts", next: AddressPartsValue) => {
    setValues((s) => ({ ...s, [key]: next }));
    setErrors((e) => {
      const out = { ...e };
      for (const n of ADDRESS_PART_NAMES) delete out[`${key}.${n}`];
      return out;
    });
  };
  const addressErrors = (key: "address_th_parts" | "address_en_parts") =>
    Object.fromEntries(
      ADDRESS_PART_NAMES.filter((n) => errors[`${key}.${n}`]).map((n) => [n, formMessageText(t, errors[`${key}.${n}`])]),
    ) as Partial<Record<AddressPartName, string>>;
  const fillEnglish = async () => {
    setFilling(true);
    try {
      const en = await englishAreaNames(values.address_th_parts);
      // keep what only the user can write in English (building, soi, road, more details)
      const kept = values.address_en_parts;
      setAddress("address_en_parts", { ...en, building: kept.building, soi: kept.soi, road: kept.road, line: kept.line });
    } catch {
      toast.error(t("common.somethingWrong"));
    } finally {
      setFilling(false);
    }
  };
  const thaiAreaFilled = ADDRESS_PART_NAMES.some((n) => n !== "line" && values.address_th_parts[n].trim() !== "");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const parsed = companyProfileInput.safeParse(values);
    if (!parsed.success) {
      setErrors(fieldErrors(parsed.error));
      return;
    }
    try {
      await update.mutateAsync(parsed.data);
      toast.success(t("finance.profileSaved"));
    } catch (error) {
      if (isApiError(error) && error.kind === "validation" && error.details.length) {
        const fieldErrs: Record<string, string> = {};
        for (const d of error.details) if (d.field) fieldErrs[d.field] = d.message;
        setErrors((prev) => ({ ...prev, ...fieldErrs }));
        if (Object.keys(fieldErrs).length) return;
      }
      setFormError({
        message: isApiError(error) ? error.userMessage : t("common.somethingWrong"),
        requestId: isApiError(error) ? error.requestId : undefined,
      });
    }
  };

  const renderText = (f: TextField) => {
    const id = `company-${f.name}`;
    const value = String(values[f.name] ?? "");
    return (
      <label key={f.name} className="flex flex-col gap-1" htmlFor={id}>
        <span className="text-[12px] font-semibold text-[var(--muted)]">{t(f.label)}</span>
        {f.kind === "textarea" ? (
          <textarea
            id={id}
            className={`${inputCls} min-h-[76px] py-2`}
            disabled={!canEdit}
            value={value}
            onChange={(e) => set(f.name, e.currentTarget.value)}
          />
        ) : (
          <input
            id={id}
            type={f.kind ?? "text"}
            inputMode={f.numeric ? "numeric" : undefined}
            autoComplete="off"
            className={inputCls}
            disabled={!canEdit}
            value={value}
            onChange={(e) => set(f.name, e.currentTarget.value)}
          />
        )}
        {f.hint && !errors[f.name] ? <span className="text-[11px] text-[var(--faint)]">{t(f.hint)}</span> : null}
        {errors[f.name] ? (
          <span className="text-[11px] text-[var(--danger)]">{formMessageText(t, errors[f.name])}</span>
        ) : null}
      </label>
    );
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
      <Panel>
        <PanelHead title={t("finance.sellerSection")} />
        <PanelBody className="flex flex-col gap-4">
          {/* UI pack 3c: issued documents keep the seller as it was when they were issued */}
          <p className="rounded-[var(--r-sm)] bg-[var(--accent-subtle)] px-3 py-2 text-[12.5px] text-[var(--foreground)]" data-testid="profile-applies-hint">
            {t("finance.profileAppliesHint")}
          </p>
          <div className="grid gap-4 md:grid-cols-2">{SELLER_FIELDS.map(renderText)}</div>
          <div className="grid gap-4 lg:grid-cols-2">
            <AddressFields
              idPrefix="company-address_th"
              legend={t("finance.addressTh")}
              value={values.address_th_parts}
              onChange={(next) => setAddress("address_th_parts", next)}
              errors={addressErrors("address_th_parts")}
              disabled={!canEdit}
              style="th"
            />
            <AddressFields
              idPrefix="company-address_en"
              legend={t("finance.addressEn")}
              value={values.address_en_parts}
              onChange={(next) => setAddress("address_en_parts", next)}
              errors={addressErrors("address_en_parts")}
              disabled={!canEdit}
              style="en"
              suggest={false}
              thaiHints={{
                building: values.address_th_parts.building,
                soi: values.address_th_parts.soi,
                road: values.address_th_parts.road,
              }}
              action={
                canEdit ? (
                  <div className="flex flex-col items-start gap-1">
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!thaiAreaFilled || filling}
                      onClick={() => void fillEnglish()}
                    >
                      <Languages size={15} aria-hidden="true" />
                      {t("address.fillFromThai")}
                    </Button>
                    <span className="text-[11px] text-[var(--faint)]">{t("address.fillFromThaiHint")}</span>
                  </div>
                ) : null
              }
            />
          </div>
        </PanelBody>
      </Panel>

      <Panel>
        <PanelHead title={t("finance.vatSection")} />
        <PanelBody className="flex flex-col gap-4">
          <label className="flex items-start gap-2 text-[13px]" htmlFor="company-vat_registered">
            <input
              id="company-vat_registered"
              type="checkbox"
              className="mt-[3px]"
              disabled={!canEdit}
              checked={values.vat_registered}
              onChange={(e) => set("vat_registered", e.currentTarget.checked)}
            />
            <span>
              <span className="font-semibold">{t("finance.vatRegistered")}</span>
              <span className="block text-[11px] text-[var(--faint)]">{t("finance.vatRegisteredHint")}</span>
            </span>
          </label>

          {values.vat_registered ? (
            <div className="grid gap-4 md:grid-cols-2">
              <label className="flex flex-col gap-1" htmlFor="company-vat_rate">
                <span className="text-[12px] font-semibold text-[var(--muted)]">{t("finance.vatRate")}</span>
                <input
                  id="company-vat_rate"
                  inputMode="decimal"
                  autoComplete="off"
                  className={inputCls}
                  disabled={!canEdit}
                  value={values.vat_rate}
                  onChange={(e) => set("vat_rate", e.currentTarget.value)}
                />
                {errors.vat_rate ? (
                  <span className="text-[11px] text-[var(--danger)]">{formMessageText(t, errors.vat_rate)}</span>
                ) : null}
              </label>
              <label className="flex items-start gap-2 self-end text-[13px]" htmlFor="company-prices_include_vat">
                <input
                  id="company-prices_include_vat"
                  type="checkbox"
                  className="mt-[3px]"
                  disabled={!canEdit}
                  checked={values.prices_include_vat}
                  onChange={(e) => set("prices_include_vat", e.currentTarget.checked)}
                />
                <span>
                  <span className="font-semibold">{t("finance.pricesIncludeVat")}</span>
                  <span className="block text-[11px] text-[var(--faint)]">{t("finance.pricesIncludeVatHint")}</span>
                </span>
              </label>
            </div>
          ) : (
            <p className="text-[12px] text-[var(--muted)]">{t("finance.vatOffNote")}</p>
          )}
          <label className="flex max-w-[240px] flex-col gap-1" htmlFor="company-default_credit_days">
            <span className="text-[12px] font-semibold text-[var(--muted)]">{t("finance.defaultCreditDays")}</span>
            <input
              id="company-default_credit_days"
              inputMode="numeric"
              autoComplete="off"
              className={inputCls}
              disabled={!canEdit}
              value={values.default_credit_days}
              onChange={(e) => set("default_credit_days", e.currentTarget.value)}
            />
            <span className="text-[11px] text-[var(--faint)]">{t("finance.defaultCreditDaysHint")}</span>
            {errors.default_credit_days ? (
              <span className="text-[11px] text-[var(--danger)]">{formMessageText(t, errors.default_credit_days)}</span>
            ) : null}
          </label>
        </PanelBody>
      </Panel>

      <PromptPayPanel
        value={String(values.promptpay_id ?? "")}
        onChange={(v) => set("promptpay_id", v)}
        error={errors.promptpay_id}
        savedId={profile.promptpay_id ?? null}
        taxId={String(values.tax_id ?? "")}
        canEdit={canEdit}
        inputClassName={inputCls}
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

      {canEdit ? (
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={update.isPending}>
            {update.isPending ? t("masterData.saving") : t("masterData.saveChanges")}
          </Button>
        </div>
      ) : null}
    </form>
  );
}

export function CompanyProfileView() {
  const t = useT();
  const { user } = useSession();
  const canEdit = canShowAction(user.role, "company-profile:write");
  const { data, isLoading, isError, error, refetch } = useCompanyProfile();

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("finance.profileTitle")}
        subtitle={
          data?.updated_at ? (
            <>
              {t("finance.profileUpdated")} <LocalDate iso={data.updated_at} />
            </>
          ) : (
            t("finance.profileSubtitle")
          )
        }
      />
      {!canEdit ? <Banner tone="info" title={t("finance.readOnly")} /> : null}
      {isLoading ? <LoadingState label={t("pages.loadingCompanyProfile")} /> : null}
      {isError ? <ErrorState error={error} onRetry={() => void refetch()} /> : null}
      {data ? <LogoPanel profile={data} canEdit={canEdit} /> : null}
      {data ? (
        // keyed on updated_at so a fresh server copy resets the form
        <ProfileForm key={data.updated_at ?? "new"} profile={data} canEdit={canEdit} />
      ) : null}
    </div>
  );
}
