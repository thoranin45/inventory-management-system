"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import { warehouseEnvelope, warehouseListEnvelope, type LocationInput, type Warehouse, type WarehouseInput } from "@/lib/api/schemas/warehouses";
import { queryKeys } from "@/lib/query/keys";

/** Phase 14B — read-only warehouse/location directory. __TRANSIT__ excluded
 * server-side; never a picker for transit storage. */
export function useWarehouses(activeOnly = true) {
  return useQuery<Warehouse[]>({
    queryKey: [...queryKeys.warehouses.all, activeOnly],
    queryFn: async ({ signal }) => {
      const env = await bffJson("/api/bff/warehouses", warehouseListEnvelope, {
        query: { active_only: activeOnly },
        signal,
      });
      return env.data;
    },
    staleTime: 60_000,
  });
}

/** Add (no `id`) or change a warehouse. The answer is the warehouse with its locations. */
export function useSaveWarehouse() {
  const client = useQueryClient();
  return useMutation<Warehouse, unknown, { id?: number; input: WarehouseInput }>({
    mutationFn: async ({ id, input }) =>
      (await bffJson(`/api/bff/warehouses${id ? `/${id}` : ""}`, warehouseEnvelope, { method: id ? "PUT" : "POST", json: input })).data,
    retry: false,
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.warehouses.all }),
  });
}

/** Add (no `id`) or change a location of one warehouse. */
export function useSaveLocation(warehouseId: number) {
  const client = useQueryClient();
  return useMutation<Warehouse, unknown, { id?: number; input: LocationInput }>({
    mutationFn: async ({ id, input }) =>
      (await bffJson(`/api/bff/warehouses/${warehouseId}/locations${id ? `/${id}` : ""}`, warehouseEnvelope, { method: id ? "PUT" : "POST", json: input })).data,
    retry: false,
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.warehouses.all }),
  });
}
