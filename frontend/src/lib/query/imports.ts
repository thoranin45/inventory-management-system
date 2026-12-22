"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { bffUpload } from "@/lib/api/binary";
import {
  importPreviewEnvelope,
  importResultEnvelope,
  type ImportKind,
  type ImportPreview,
  type ImportResult,
} from "@/lib/api/schemas/imports";
import { queryKeys } from "./keys";

function fileForm(file: File): FormData {
  const form = new FormData();
  form.append("file", file, file.name);
  return form;
}

/** Check a file against the server's rules. Saves nothing, so it can run any number of times. */
export function usePreviewImport() {
  return useMutation<ImportPreview, unknown, { kind: ImportKind; file: File }>({
    mutationFn: async ({ kind, file }) =>
      (await bffUpload(`/api/bff/imports/${kind}/preview`, fileForm(file), importPreviewEnvelope)).data,
    retry: false,
  });
}

/**
 * Save the whole file, or nothing. `idempotencyKey` stays the same for one file, so a retry after
 * a dropped connection replays the first result instead of importing twice.
 */
export function useCommitImport() {
  const qc = useQueryClient();
  return useMutation<ImportResult, unknown, { kind: ImportKind; file: File; idempotencyKey: string }>({
    mutationFn: async ({ kind, file, idempotencyKey }) =>
      (
        await bffUpload(`/api/bff/imports/${kind}/commit`, fileForm(file), importResultEnvelope, {
          headers: { "Idempotency-Key": idempotencyKey },
        })
      ).data,
    retry: false,
    onSuccess: (result) => {
      const keys =
        result.kind === "products"
          ? [queryKeys.products.all, queryKeys.categories.all, queryKeys.units.all, queryKeys.brands.all]
          : result.kind === "customers"
            ? [queryKeys.customers.all]
            : result.kind === "suppliers"
              ? [queryKeys.suppliers.all]
              : [queryKeys.products.all, queryKeys.stock.all, queryKeys.batches.all, queryKeys.inventoryLedger.all,
                 queryKeys.reports.all, queryKeys.dashboardSummary];
      for (const queryKey of [...keys, queryKeys.audit.all]) void qc.invalidateQueries({ queryKey });
    },
  });
}
