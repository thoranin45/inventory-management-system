import { z } from "zod";

import { apiEnvelope } from "./common";

export const warehouseLocationSchema = z.object({
  id: z.number(),
  location_code: z.string(),
  location_name: z.string().nullable(),
  location_type: z.string().nullable(),
  is_active: z.boolean(),
  /** MAIN / DEFAULT: keeps its code and stays on */
  is_default: z.boolean().optional(),
  /** products with something on hand here */
  product_count: z.number().optional(),
});
export type WarehouseLocation = z.infer<typeof warehouseLocationSchema>;

export const warehouseSchema = z.object({
  id: z.number(),
  warehouse_code: z.string(),
  warehouse_name: z.string(),
  warehouse_type: z.string().nullable(),
  address: z.string().nullish(),
  is_active: z.boolean(),
  is_default: z.boolean().optional(),
  locations: z.array(warehouseLocationSchema),
});
export type Warehouse = z.infer<typeof warehouseSchema>;

export const warehouseListEnvelope = apiEnvelope(z.array(warehouseSchema));
export const warehouseEnvelope = apiEnvelope(warehouseSchema);

/** Shown in capitals everywhere, as the backend stores them. */
const code = (label: string) =>
  z
    .string()
    .trim()
    .toUpperCase()
    .min(1, `${label} is required`)
    .max(50, `${label} must be 50 characters or fewer`)
    .regex(/^(?!__)\S+$/, "A code can’t contain spaces or start with __");

const optional = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} must be ${max} characters or fewer`)
    .transform((v) => v || null);

export const warehouseInput = z.object({
  warehouse_code: code("Warehouse code"),
  warehouse_name: z.string().trim().min(1, "Warehouse name is required").max(255, "Warehouse name must be 255 characters or fewer"),
  address: optional(500, "Address"),
  is_active: z.boolean(),
});
export type WarehouseInput = z.infer<typeof warehouseInput>;

export const locationInput = z.object({
  location_code: code("Location code"),
  location_name: optional(255, "Location name"),
  is_active: z.boolean(),
});
export type LocationInput = z.infer<typeof locationInput>;
