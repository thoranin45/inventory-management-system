"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import { productDetailEnvelope } from "@/lib/api/schemas/products";
import { roundHalfUp } from "@/lib/decimal";
import { queryKeys } from "./keys";

interface PriceLine {
  read: () => { product_id: number; unit_price: string };
  write: (price: string) => void;
}

/**
 * Fill an order line's price with the picked product's list price. The price
 * stays editable: only an empty price, or one this hook filled in, is replaced.
 */
export function useListPriceFill() {
  const qc = useQueryClient();
  const filled = React.useRef<Record<number, string>>({});
  return React.useCallback(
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
        const price = Number(product.price) > 0 ? roundHalfUp(String(product.price), 2) : "";
        if (!price && !before) return;
        filled.current[index] = price;
        line.write(price);
      } catch {
        // no price: the person types it
      }
    },
    [qc],
  );
}
