"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import { documentTrailEnvelope, noteAddedEnvelope, type DocumentTrail, type OrderKind } from "@/lib/api/schemas/document-trail";
import { queryKeys } from "./keys";

/** The history of an order and the documents made from it: asked again each time its page opens. */
export function useDocumentTrail(kind: OrderKind, id: number) {
  return useQuery<DocumentTrail>({
    queryKey: queryKeys.documentTrail(kind, id),
    queryFn: async ({ signal }) => (await bffJson(`/api/bff/documents/${kind}/${id}/trail`, documentTrailEnvelope, { signal })).data,
    staleTime: 0,
    retry: false,
  });
}

/** A note for the team. It can't be changed or removed afterwards. */
export function useAddNote(kind: OrderKind, id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (text: string) => bffJson(`/api/bff/documents/${kind}/${id}/notes`, noteAddedEnvelope, { method: "POST", json: { text } }),
    retry: false,
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.documentTrail(kind, id) }),
  });
}
