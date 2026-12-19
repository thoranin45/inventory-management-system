"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bffUpload } from "@/lib/api/binary";
import { bffJson } from "@/lib/api/browser";
import {
  companyProfileEnvelope,
  promptPayCheckEnvelope,
  type CompanyProfile,
  type CompanyProfileInput,
  type PromptPayCheck,
} from "@/lib/api/schemas/company-profile";
import { queryKeys } from "./keys";

const RETRY_ONCE_NOT_AUTH = (failureCount: number, error: unknown) => {
  const kind = (error as { kind?: string })?.kind;
  if (kind === "unauthorized" || kind === "forbidden" || kind === "validation" || kind === "conflict") return false;
  return failureCount < 1;
};

/** F0b: the seller's company profile (defaults with VAT off until first saved). */
export function useCompanyProfile() {
  return useQuery<CompanyProfile>({
    queryKey: queryKeys.companyProfile,
    queryFn: async ({ signal }) => {
      const env = await bffJson("/api/bff/company-profile", companyProfileEnvelope, { signal });
      return env.data;
    },
    staleTime: 60_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** Full replacement (PUT). Admin only; the backend writes an audit row. */
export function useUpdateCompanyProfile() {
  const qc = useQueryClient();
  return useMutation<CompanyProfile, unknown, CompanyProfileInput>({
    mutationFn: async (json) => {
      const env = await bffJson("/api/bff/company-profile", companyProfileEnvelope, { method: "PUT", json });
      return env.data;
    },
    retry: false,
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.companyProfile, data);
      void qc.invalidateQueries({ queryKey: queryKeys.audit.all });
    },
  });
}

/** I3: a 1-baht QR for the SAVED PromptPay id (admin), keyed on the id so a new id fetches anew. */
export function usePromptPayCheck(promptpayId: string | null | undefined, enabled: boolean) {
  return useQuery<PromptPayCheck>({
    queryKey: queryKeys.promptPayCheck(promptpayId ?? ""),
    queryFn: async ({ signal }) => {
      const env = await bffJson("/api/bff/company-profile/promptpay-check", promptPayCheckEnvelope, { signal });
      return env.data;
    },
    enabled: enabled && !!promptpayId,
    staleTime: Infinity,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

/** UI pack 3b: upload or replace the company logo (admin). The server stores a re-encoded PNG. */
export function useUploadCompanyLogo() {
  const qc = useQueryClient();
  return useMutation<CompanyProfile, unknown, File>({
    mutationFn: async (file) => {
      const form = new FormData();
      form.append("file", file, file.name);
      const env = await bffUpload("/api/bff/company-profile/logo", form, companyProfileEnvelope, { method: "PUT" });
      return env.data;
    },
    retry: false,
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.companyProfile, data);
      void qc.invalidateQueries({ queryKey: queryKeys.audit.all });
    },
  });
}

/** UI pack 3b: remove the company logo (admin). Documents then print the name only. */
export function useDeleteCompanyLogo() {
  const qc = useQueryClient();
  return useMutation<CompanyProfile, unknown, void>({
    mutationFn: async () => {
      const env = await bffJson("/api/bff/company-profile/logo", companyProfileEnvelope, { method: "DELETE" });
      return env.data;
    },
    retry: false,
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.companyProfile, data);
      void qc.invalidateQueries({ queryKey: queryKeys.audit.all });
    },
  });
}

/** The logo image URL; the version query makes the browser fetch a replaced logo. */
export function companyLogoUrl(updatedAt: string): string {
  return `/api/bff/company-profile/logo?v=${encodeURIComponent(updatedAt)}`;
}
