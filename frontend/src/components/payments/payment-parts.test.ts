import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const query = { data: { items: [{ id: 5 }] } as unknown, isLoading: false, isPlaceholderData: false };
vi.mock("@/lib/query/invoices", () => ({ useInvoices: () => query }));
vi.mock("@/lib/query/sales", () => ({ useCustomerSearch: () => ({ data: [], isFetching: false }) }));

import { useOpenInvoices } from "./payment-parts";

it("never hands out the invoices of the customer before while those of this one are fetched", () => {
  const { result, rerender } = renderHook(({ customer }) => useOpenInvoices(customer), { initialProps: { customer: 3 } });
  expect(result.current).toMatchObject({ data: { items: [{ id: 5 }] }, isLoading: false });
  query.isPlaceholderData = true; // customer 4 was picked, and the list keeps its old rows meanwhile
  rerender({ customer: 4 });
  expect(result.current).toMatchObject({ data: undefined, isLoading: true });
});
