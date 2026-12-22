import { z } from "zod";

import { apiEnvelope } from "./common";

/** GL0: /api/v1/gl (Admin only). Mirrors app/services/gl_account_service.py and gl_period_service.py. */

export const ACCOUNT_TYPES = ["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const glAccountSchema = z.object({
  id: z.number(),
  code: z.string(),
  name_th: z.string(),
  name_en: z.string().nullable(),
  account_type: z.enum(ACCOUNT_TYPES),
  parent_id: z.number().nullable(),
  /** 0 = not inside any group */
  level: z.number(),
  is_group: z.boolean(),
  is_active: z.boolean(),
  description: z.string().nullable(),
  has_entries: z.boolean(),
});
export type GlAccount = z.infer<typeof glAccountSchema>;

export interface GlAccountInput {
  code: string;
  name_th: string;
  name_en: string | null;
  account_type: AccountType;
  parent_id: number | null;
  is_group: boolean;
  description: string | null;
}
export type GlAccountUpdate = GlAccountInput & { is_active: boolean };

/** Form values; messages are i18n keys. The code pattern is the server's (gl_schema.py). */
export const glAccountFormSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, "gl.errCodeRequired")
    .regex(/^[0-9]{1,12}(-[0-9]{1,6})?$/, "gl.errCodeFormat"),
  name_th: z.string().trim().min(1, "gl.errNameRequired").max(200, "gl.errTooLong"),
  name_en: z.string().trim().max(200, "gl.errTooLong"),
  description: z.string().trim().max(1000, "gl.errTooLong"),
});

export const accountingPeriodSchema = z.object({
  id: z.number(),
  period_no: z.number(),
  start_date: z.string(),
  end_date: z.string(),
  status: z.enum(["OPEN", "CLOSED"]),
});

export const fiscalYearSchema = z.object({
  id: z.number(),
  name: z.string(),
  start_date: z.string(),
  end_date: z.string(),
  has_entries: z.boolean(),
  periods: z.array(accountingPeriodSchema),
});
export type FiscalYear = z.infer<typeof fiscalYearSchema>;

export interface FiscalYearInput {
  start_date: string;
  months: number;
  name: string | null;
}

export const glAccountsEnvelope = apiEnvelope(z.array(glAccountSchema));
export const glAccountEnvelope = apiEnvelope(glAccountSchema);
export const fiscalYearsEnvelope = apiEnvelope(z.array(fiscalYearSchema));
export const fiscalYearEnvelope = apiEnvelope(fiscalYearSchema);
export const glDeletedEnvelope = apiEnvelope(z.object({ id: z.number(), deleted: z.boolean() }));
