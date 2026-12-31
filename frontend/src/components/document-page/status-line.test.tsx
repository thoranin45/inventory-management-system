import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { HistoryEvent } from "@/lib/api/schemas/document-trail";
import { StatusLine, stepStates, type Step } from "./status-line";

const STEPS: Step[] = [
  { key: "draft", statuses: ["DRAFT"], label: "status.DRAFT" },
  { key: "confirmed", statuses: ["CONFIRMED"], label: "status.CONFIRMED" },
  { key: "goods", statuses: ["PICKING", "PACKING", "READY_TO_SHIP"], label: "docPage.stepGoods" },
  { key: "shipped", statuses: ["SHIPPED"], label: "status.SHIPPED" },
];

let id = 0;
const event = (over: Partial<HistoryEvent>): HistoryEvent => ({
  id: ++id, at: "2026-12-18T02:11:00Z", username: "nok", action: "X", document: null, from_status: null, to_status: null, detail: "", receipt_number: null, goods: [], ...over,
});
const CREATED = event({ action: "CREATE_SALES_ORDER", username: "mae" });
const moved = (to: string, username = "nok", action = "X") => event({ to_status: to, username, action });

const states = (status: string, history: HistoryEvent[]) => stepStates(STEPS, status, history).map((s) => s.state);
const who = (status: string, history: HistoryEvent[]) => stepStates(STEPS, status, history).map((s) => s.by?.username ?? null);

describe("stepStates", () => {
  it("what is behind is done, and the last step is done once it is reached", () => {
    expect(states("PACKING", [])).toEqual(["done", "done", "current", "ahead"]);
    expect(states("SHIPPED", [])).toEqual(["done", "done", "done", "done"]);
  });

  it("names who brought the order to each step, the last time they did", () => {
    const history = [moved("PACKING", "somchai"), moved("PICKING", "nok"), moved("CONFIRMED", "mae"), CREATED];
    expect(who("PACKING", history)).toEqual(["mae", "mae", "somchai", null]);
  });

  it("says that picking was skipped when the order was shipped in one step", () => {
    const history = [moved("SHIPPED"), moved("READY_TO_SHIP", "nok", "SKIP_PICK_AND_PACK"), moved("CONFIRMED"), CREATED];
    expect(stepStates(STEPS, "SHIPPED", history).map((s) => s.skipped)).toEqual([false, false, true, false]);
  });

  it("an order without a history claims nothing about who or what was skipped", () => {
    expect(stepStates(STEPS, "SHIPPED", []).every((s) => s.by === null && !s.skipped)).toBe(true);
  });

  it("a note or a linked document is no step", () => {
    const note = event({ action: "ADD_NOTE", detail: "hi" });
    const invoice = event({ action: "ISSUE_INVOICE", document: { kind: "INVOICE", id: 1, number: "INV-1" }, to_status: "SHIPPED", username: "x" });
    expect(who("CONFIRMED", [note, invoice, moved("CONFIRMED", "mae"), CREATED])).toEqual(["mae", "mae", null, null]);
  });

  it("a cancelled order keeps the steps it had reached", () => {
    expect(states("CANCELLED", [moved("CANCELLED"), moved("CONFIRMED"), CREATED])).toEqual(["done", "done", "ahead", "ahead"]);
  });
});

describe("StatusLine: a document that ended early", () => {
  const PAPER: Step[] = [
    { key: "draft", statuses: ["DRAFT"], label: "status.DRAFT" },
    { key: "issued", statuses: ["ISSUED"], label: "status.ISSUED" },
    { key: "accepted", statuses: ["ACCEPTED"], label: "quotations.accept" },
  ];

  it.each([
    ["INVOICE", "VOID", "Void"],
    ["QUOTATION", "REJECTED", "Declined"], // by the customer
    ["STOCK_ADJUSTMENT", "REJECTED", "Rejected"], // by an admin
  ] as const)("%s %s says who and when, and keeps the steps it had reached", (kind, status, said) => {
    const history = [moved(status, "mae"), moved("ISSUED", "nok"), CREATED];
    expect(stepStates(PAPER, status, history).map((s) => [s.state, s.skipped])).toEqual([["done", false], ["done", false], ["ahead", false]]);
    render(<StatusLine kind={kind} steps={PAPER} status={status} history={history} label="Steps" />);
    expect(screen.getByText(said).parentElement).toHaveTextContent(/mae · /);
    expect(screen.queryByText("Done")).toBeNull();
  });

  it("a voided receipt of the document is not its own end", () => {
    const other = event({ to_status: "VOID", username: "x", document: { kind: "PAYMENT_RECEIPT", id: 9, number: "RC-1" } });
    render(<StatusLine kind="SALES_ORDER" steps={PAPER} status="VOID" history={[other, moved("VOID", "mae"), CREATED]} label="Steps" />);
    expect(screen.getByText("Void").parentElement).toHaveTextContent(/mae · /);
  });
});

describe("StatusLine", () => {
  const show = (status: string, history: HistoryEvent[] = []) => render(<StatusLine kind="SALES_ORDER" steps={STEPS} status={status} history={history} label="Steps" />);

  it("marks the step it is at, and says which part of it", () => {
    show("PACKING", [moved("PACKING", "somchai"), CREATED]);
    const items = within(screen.getByRole("list", { name: "Steps" })).getAllByRole("listitem");
    expect(items[2]).toHaveAttribute("aria-current", "step");
    expect(items[2]).toHaveTextContent(/Pick and pack · Packing somchai · /);
    expect(items.filter((i) => i.hasAttribute("aria-current"))).toHaveLength(1);
  });

  it("does not rely on colour: a finished step says so", () => {
    show("CONFIRMED");
    const items = screen.getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Done");
    expect(items[2]).not.toHaveTextContent("Done");
  });

  it("a cancelled order says who cancelled it, and has no steps left to show", () => {
    show("CANCELLED", [moved("CANCELLED", "mae"), CREATED]);
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.getByText("Cancelled").parentElement).toHaveTextContent(/mae · /);
    expect(screen.queryByText("Done")).toBeNull();
  });
});
