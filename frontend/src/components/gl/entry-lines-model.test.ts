import { describe, expect, it } from "vitest";

import type { OpeningSuggestion, PostingSetup } from "@/lib/api/schemas/gl";
import {
  balancingLine,
  clearingAccount,
  lineErrors,
  linesProblem,
  newLine,
  parseAmount,
  partyOf,
  toLineInputs,
  totalsOf,
  withSuggestion,
} from "./entry-lines-model";

const setup: PostingSetup = {
  enabled: false,
  start_date: "2027-01-01",
  start_date_lock: null,
  rules: [
    { role: "TRADE_RECEIVABLE", group: "SALES", account_types: ["ASSET"], account_id: 10 },
    { role: "TRADE_PAYABLE", group: "PURCHASES", account_types: ["LIABILITY"], account_id: 20 },
    { role: "INVENTORY", group: "STOCK", account_types: ["ASSET"], account_id: 30 },
    { role: "GOODS_NOT_INVOICED", group: "PURCHASES", account_types: ["LIABILITY"], account_id: null },
    { role: "OPENING_STOCK", group: "STOCK", account_types: ["EQUITY"], account_id: 90 },
  ],
};

describe("amounts", () => {
  it("reads what people type and refuses the rest", () => {
    expect(["1,250.5", " 12 000 ", "0.05", ""].map(parseAmount)).toEqual(["1250.50", "12000.00", "0.05", "0.00"]);
    expect(["1.005", "-5", "abc", "1e3", "1234567890123"].map(parseAmount)).toEqual([null, null, null, null, null]);
  });

  it("adds up without floating point and finds the missing side", () => {
    const lines = [newLine({ debit: "0.1" }), newLine({ debit: "0.2" }), newLine({ credit: "0.25" }), newLine({ credit: "oops" })];
    expect(totalsOf(lines)).toEqual({ debit: "0.30", credit: "0.25", difference: "0.05" });
    expect(balancingLine(lines, "9")).toMatchObject({ accountId: "9", debit: "", credit: "0.05" });
    expect(balancingLine([newLine({ credit: "7" })])).toMatchObject({ accountId: "", debit: "7.00", credit: "" });
  });
});

describe("checking lines", () => {
  it("ignores an untouched line and names what a touched one lacks", () => {
    expect(lineErrors(newLine())).toEqual({});
    expect(lineErrors(newLine({ description: "rent" }))).toEqual({ account: "entry.errAccount", amount: "entry.errOneSide" });
    expect(lineErrors(newLine({ accountId: "1", debit: "0" }))).toEqual({ amount: "entry.errOneSide" });
    expect(lineErrors(newLine({ accountId: "1", debit: "1.234" }))).toEqual({ amount: "entry.errAmountFormat" });
  });

  it("needs two complete lines that balance", () => {
    const debit = newLine({ accountId: "1", debit: "100" });
    expect(linesProblem([debit, newLine()])).toBe("entry.errTwoLines");
    expect(linesProblem([debit, newLine({ accountId: "2" })])).toBe("entry.errLines");
    expect(linesProblem([debit, newLine({ accountId: "2", credit: "99.99" })])).toBe("entry.errBalance");
    expect(linesProblem([debit, newLine(), newLine({ accountId: "2", credit: "100.00" })])).toBeNull();
  });

  it("sends only the lines in use", () => {
    const lines = [
      newLine({ accountId: "10", debit: "1,000", customer: { id: 4, label: "Acme" }, description: " old invoice " }),
      newLine(),
      newLine({ accountId: "90", credit: "1000" }),
    ];
    expect(toLineInputs(lines)).toEqual([
      { account_id: 10, debit: "1000.00", credit: "0.00", description: "old invoice", customer_id: 4, supplier_id: null },
      { account_id: 90, debit: "0.00", credit: "1000.00", description: null, customer_id: null, supplier_id: null },
    ]);
  });
});

describe("opening balances", () => {
  it("knows whose balance an account holds", () => {
    expect(["10", "20", "30", ""].map((id) => partyOf(setup, id))).toEqual(["customer", "supplier", null, null]);
    expect(clearingAccount(setup)).toBe("90");
  });

  it("replaces what documents tell and keeps what was typed", () => {
    const suggestion = {
      lines: [
        { account_id: 10, debit: "107.00", credit: "0.00", customer_id: 4, customer_name: "Acme", supplier_id: null, supplier_name: null },
        { account_id: 30, debit: "50.00", credit: "0.00", customer_id: null, customer_name: null, supplier_id: null, supplier_name: null },
      ],
    } as unknown as OpeningSuggestion;
    const typed = [newLine({ accountId: "10", debit: "1" }), newLine({ accountId: "11", debit: "900" }), newLine()];
    const lines = withSuggestion(typed, suggestion, setup);
    expect(lines.map((l) => [l.accountId, l.debit, l.customer?.label])).toEqual([
      ["10", "107.00", "Acme"], ["30", "50.00", undefined], ["11", "900", undefined],
    ]);
    // Asking twice gives the same lines.
    expect(withSuggestion(lines, suggestion, setup)).toHaveLength(3);
  });
});
