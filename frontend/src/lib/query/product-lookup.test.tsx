import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const bffJson = vi.fn();
vi.mock("@/lib/api/browser", () => ({ bffJson: (...a: unknown[]) => bffJson(...a) }));

import { useProductLookup } from "./sales";

it("asks for exactly the products of the page, a hundred at a time, switched-off ones included", async () => {
  bffJson.mockImplementation(async (_path: string, _schema: unknown, { query }: { query: { ids: string } }) => ({
    data: { items: query.ids.split(",").map((id) => ({ id: Number(id), sku: `P-${id}`, product_name: `Product ${id}`, track_batch: false, track_expiry: false })) },
  }));
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const ids = Array.from({ length: 130 }, (_, i) => i + 500);
  const { result } = renderHook(() => useProductLookup([...ids, 500]), { wrapper });
  await waitFor(() => expect(result.current.data).toBeDefined());
  expect(result.current.data![629].sku).toBe("P-629");
  const queries = bffJson.mock.calls.map((c) => c[2].query);
  expect(queries.map((q) => q.ids.split(",").length)).toEqual([100, 30]);
  expect(queries[0]).toMatchObject({ status: "all", page: 1, page_size: 100 });
});
