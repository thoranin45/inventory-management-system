import { z } from "zod";

import { addressPartsField, addressPartsToForm, type AddressPartsValue } from "@/lib/thai-address";
import { apiEnvelope, decimalString } from "./common";
import { branchCodeField, nullableText, promptPayField, taxIdField, VAT_RATE_MESSAGE } from "./finance-fields";
import { addressPartsRowSchema } from "./master-data";

/**
 * F0b: the seller's company profile (GET/PUT /company-profile). Mirrors
 * CompanyProfileResponse / CompanyProfileUpdate (app/schemas/company_profile_schema.py).
 * PUT is a full replacement, so the form always sends every field.
 */

export const companyProfileSchema = z.object({
  legal_name_th: z.string().nullish(),
  legal_name_en: z.string().nullish(),
  tax_id: z.string().nullish(),
  branch_code: z.string().nullish(),
  address_th: z.string().nullish(),
  address_en: z.string().nullish(),
  phone: z.string().nullish(),
  email: z.string().nullish(),
  vat_registered: z.boolean(),
  vat_rate: decimalString,
  prices_include_vat: z.boolean(),
  default_credit_days: z.number().optional(),
  // I3: PromptPay id for the payment QR on invoices and billing notes (null = no QR)
  promptpay_id: z.string().nullish(),
  updated_at: z.string().nullish(),
  // UI pack 3b: both addresses as parts, and the stored logo (bytes via GET /company-profile/logo)
  address_th_parts: addressPartsRowSchema.nullish(),
  address_en_parts: addressPartsRowSchema.nullish(),
  logo: z
    .object({ width: z.number(), height: z.number(), byte_size: z.number(), updated_at: z.string() })
    .nullish(),
});
export type CompanyProfile = z.infer<typeof companyProfileSchema>;

export const companyProfileEnvelope = apiEnvelope(companyProfileSchema);

const optionalEmail = nullableText(255, "Email").refine((v) => v === null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "Enter a valid email address");

export const companyProfileInput = z.object({
  legal_name_th: nullableText(255, "Legal name (Thai)"),
  legal_name_en: nullableText(255, "Legal name (English)"),
  tax_id: taxIdField,
  branch_code: branchCodeField,
  // UI pack 3b: addresses go as parts; the API prints Thai parts the Thai way
  // and English parts comma-separated. All parts empty → null clears it.
  address_th_parts: addressPartsField,
  address_en_parts: addressPartsField,
  phone: nullableText(50, "Phone"),
  email: optionalEmail,
  vat_registered: z.boolean(),
  vat_rate: z
    .string()
    .trim()
    .refine((v) => /^\d{1,3}(\.\d{1,2})?$/.test(v) && Number(v) <= 100, VAT_RATE_MESSAGE),
  prices_include_vat: z.boolean(),
  // F2b: invoice due date = issue date + these days (0 = cash).
  default_credit_days: z
    .string()
    .trim()
    .refine((v) => /^\d{1,3}$/.test(v) && Number(v) <= 365, "Enter 0 to 365 days")
    .transform(Number),
  promptpay_id: promptPayField,
});
/** What the form holds (strings, booleans and the two address part sets). */
export type CompanyProfileForm = Omit<z.input<typeof companyProfileInput>, "address_th_parts" | "address_en_parts"> & {
  address_th_parts: AddressPartsValue;
  address_en_parts: AddressPartsValue;
};
/** What is sent to PUT /company-profile. */
export type CompanyProfileInput = z.output<typeof companyProfileInput>;

export function companyProfileToForm(p: CompanyProfile): CompanyProfileForm {
  return {
    legal_name_th: p.legal_name_th ?? "",
    legal_name_en: p.legal_name_en ?? "",
    tax_id: p.tax_id ?? "",
    branch_code: p.branch_code ?? "",
    address_th_parts: addressPartsToForm(p.address_th_parts ?? (p.address_th ? { line: p.address_th } : null)),
    address_en_parts: addressPartsToForm(p.address_en_parts ?? (p.address_en ? { line: p.address_en } : null)),
    phone: p.phone ?? "",
    email: p.email ?? "",
    vat_registered: p.vat_registered,
    vat_rate: p.vat_rate,
    prices_include_vat: p.prices_include_vat,
    default_credit_days: String(p.default_credit_days ?? 30),
    promptpay_id: p.promptpay_id ?? "",
  };
}

/** I3: GET /company-profile/promptpay-check — a 1-baht QR for the saved id (rows of "0"/"1"). */
export const promptPayCheckSchema = z.object({
  promptpay_id: z.string(),
  promptpay_id_display: z.string(),
  payee: z.string().nullish(),
  amount: decimalString,
  payload: z.string(),
  modules: z.array(z.string()),
});
export type PromptPayCheck = z.infer<typeof promptPayCheckSchema>;
export const promptPayCheckEnvelope = apiEnvelope(promptPayCheckSchema);
