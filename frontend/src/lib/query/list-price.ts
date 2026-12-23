"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import { productDetailEnvelope } from "@/lib/api/schemas/products";
import { unitPrice, type ProductUnit } from "@/lib/api/schemas/units";
import { queryKeys } from "./keys";

interface PriceLine {
  read: () => { product_id: number; unit_price: string };
  write: (price: string) => void;
}

/**
 * Fill an order line's price with the picked product's list price. The price
 * stays editable: only an empty price, or one this hook filled in, is replaced.
 * Choosing another unit always replaces it: a price per bottle means nothing for a carton.
 */
export function useListPriceFill() {
  const qc = useQueryClient();
  const filled = React.useRef<Record<number, string>>({});
  const forProduct = React.useCallback(
    async (index: number, productId: number, line: PriceLine) => {
      const before = line.read().unit_price;
      if (before && before !== filled.current[index]) return;
      try {
        const product = await qc.fetchQuery({
          queryKey: queryKeys.products.detail(productId),
          queryFn: async () => (await bffJson(`/api/bff/products/${productId}`, productDetailEnvelope)).data,
          staleTime: 60_000,
        });
        const now = line.read();
        if (now.product_id !== productId || now.unit_price !== before) return; // changed while we asked
        const price = unitPrice(product.price, null);
        if (!price && !before) return;
        filled.current[index] = price;
        line.write(price);
      } catch {
        // no price: the person types it
      }
    },
    [qc],
  );
  const forUnit = React.useCallback((index: number, unit: ProductUnit | null, listPrice: string | null | undefined, line: PriceLine) => {
    const price = unitPrice(listPrice, unit);
    filled.current[index] = price;
    line.write(price);
  }, []);
  return { forProduct, forUnit };
}
