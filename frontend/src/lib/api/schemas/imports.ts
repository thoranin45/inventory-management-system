import { z } from "zod";

import { apiEnvelope } from "./common";

/**
 * Excel import. Mirrors app/services/data_import_service.py (POST /imports/{kind}/preview and
 * /commit). Every problem is a code with parameters, so the page shows it in Thai or English;
 * `message` is the server's English fallback for codes this build does not know yet.
 */

export const IMPORT_KINDS = ["products", "customers", "suppliers", "opening_stock"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

export const importProblemSchema = z.object({
  code: z.string(),
  column: z.string().nullable(),
  params: z.record(z.string(), z.unknown()).default({}),
  message: z.string(),
});
export type ImportProblem = z.infer<typeof importProblemSchema>;

export const importColumnSchema = z.object({
  key: z.string(),
  th: z.string(),
  en: z.string(),
  kind: z.string(),
  required: z.boolean(),
  /** A separate address column: the one-cell address column it is part of. */
  part_of: z.string().nullish(),
});
export type ImportColumn = z.infer<typeof importColumnSchema>;

const cellValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const importRowSchema = z.object({
  row: z.number(),
  ok: z.boolean(),
  values: z.record(z.string(), cellValue),
  /** What the person typed in a cell that could not be read (its value is null). */
  typed: z.record(z.string(), z.string()).default({}),
  problems: z.array(importProblemSchema),
});
export type ImportRow = z.infer<typeof importRowSchema>;

export const importPreviewSchema = z.object({
  kind: z.enum(IMPORT_KINDS),
  columns: z.array(importColumnSchema),
  file_problem: importProblemSchema.nullable(),
  total_rows: z.number(),
  ok_rows: z.number(),
  error_rows: z.number(),
  rows: z.array(importRowSchema),
  rows_truncated: z.boolean(),
  summary: z.record(z.string(), z.unknown()),
  can_import: z.boolean(),
});
export type ImportPreview = z.infer<typeof importPreviewSchema>;
export const importPreviewEnvelope = apiEnvelope(importPreviewSchema);

export const importResultSchema = z.object({
  kind: z.enum(IMPORT_KINDS),
  import_ref: z.string(),
  created: z.number(),
  summary: z.record(z.string(), z.unknown()),
  replayed: z.boolean(),
});
export type ImportResult = z.infer<typeof importResultSchema>;
export const importResultEnvelope = apiEnvelope(importResultSchema);

/** The page a kind's records show up on after an import. */
export const IMPORT_DESTINATION: Record<ImportKind, string> = {
  products: "/products",
  customers: "/customers",
  suppliers: "/suppliers",
  opening_stock: "/stock",
};

/** Numbers the summary holds for a kind (missing or odd values read as 0 / []). */
export function summaryNumber(summary: Record<string, unknown>, key: string): number {
  const value = summary[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function summaryStrings(summary: Record<string, unknown>, key: string): string[] {
  const value = summary[key];
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

export function summaryText(summary: Record<string, unknown>, key: string): string | null {
  const value = summary[key];
  return typeof value === "string" ? value : null;
}
