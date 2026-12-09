"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import {
  userEnvelope,
  usersEnvelope,
  type CreateUserInput,
  type ResetPasswordInput,
  type UpdateUserInput,
  type UserRow,
} from "@/lib/api/schemas/users";
import { queryKeys } from "./keys";

const RETRY_ONCE_NOT_AUTH = (failureCount: number, error: unknown) => {
  const kind = (error as { kind?: string })?.kind;
  if (kind === "unauthorized" || kind === "forbidden") return false;
  return failureCount < 1;
};

/** Go-live G2: every account (Admin only; pass `enabled: false` for other roles). */
export function useUsers({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery<UserRow[]>({
    queryKey: queryKeys.users.all,
    enabled,
    queryFn: async ({ signal }) => (await bffJson("/api/bff/users", usersEnvelope, { signal })).data,
    staleTime: 15_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
}

function useUserMutation<Vars>(run: (vars: Vars) => Promise<UserRow>) {
  const qc = useQueryClient();
  return useMutation<UserRow, unknown, Vars>({
    mutationFn: run,
    retry: false,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.users.all });
      void qc.invalidateQueries({ queryKey: queryKeys.audit.all });
    },
  });
}

/** Create an account. By default its password is temporary (must change at first sign-in). */
export function useCreateUser() {
  return useUserMutation<CreateUserInput>(async (json) =>
    (await bffJson("/api/bff/users", userEnvelope, { method: "POST", json })).data,
  );
}

/** Change a role and/or turn an account on or off. Ends that user's sessions. */
export function useUpdateUser() {
  return useUserMutation<{ id: number; changes: UpdateUserInput }>(async ({ id, changes }) =>
    (await bffJson(`/api/bff/users/${id}`, userEnvelope, { method: "PATCH", json: changes })).data,
  );
}

/** Set a temporary password for someone else. Ends that user's sessions. */
export function useResetPassword() {
  return useUserMutation<{ id: number } & ResetPasswordInput>(async ({ id, ...json }) =>
    (await bffJson(`/api/bff/users/${id}/reset-password`, userEnvelope, { method: "POST", json })).data,
  );
}
