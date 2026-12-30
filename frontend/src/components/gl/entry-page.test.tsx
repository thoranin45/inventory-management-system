import * as React from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HistoryEvent, LinkedDocument } from "@/lib/api/schemas/document-trail";
import type { JournalEntryDetail } from "@/lib/api/schemas/gl";
import { resetTrail } from "@/lib/doc-trail";
import { LanguageProvider } from "@/lib/i18n/client";

const me = vi.hoisted(() => ({ id: 1, username: "owner", role: "ADMIN" }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: me }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: React.ComponentProps<"a">) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
const asked = vi.hoisted(() => vi.fn());
let entry: JournalEntryDetail;
vi.mock("@/lib/query/gl", () => ({
  useJournalEntry: (id: number | null) => {
    asked(id);
    return { data: id === null ? undefined : entry, isError: false, error: undefined, refetch: vi.fn() };
  },
  useGlAccounts: () => ({ data: [] }),
  usePostManualEntry: () => ({ mutateAsync: vi.fn() }),
  useReverseManualEntry: () => ({ mutateAsync: vi.fn() }),
}));
let links: LinkedDocument[] = [];
let history: HistoryEvent[] = [];
vi.mock("@/lib/query/document-trail", () => ({
  useDocumentTrail: () => ({ data: { links, history }, isLoading: false, isError: false }),
  useAddNote: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/components/documents/attachments", () => ({
  AttachmentsSection: ({ type, id }: { type: string; id: number }) => <div data-testid="files">{`${type} ${id}`}</div>,
}));

import { EntryPage } from "./entry-page";

const nobody = { customer_id: null, customer_name: null, supplier_id: null, supplier_name: null };
const ENTRY: JournalEntryDetail = {
  id: 71, entry_number: "JV-2026-0071", entry_date: "2026-12-22", source_type: "INVOICE", source_id: 5,
  document_number: "INV-2026-0005", description: "INV-2026-0005 · Acme", total: "107.00", reverses_entry_number: null,
  reversed_by_entry_number: null, posted_at: "2026-12-22T03:00:00Z",
  lines: [
    { line_no: 1, account_id: 1, account_code: "1110", account_name_th: "ลูกหนี้", account_name_en: "Receivables", debit: "107.00", credit: "0.00", description: null, ...nobody, customer_id: 8, customer_name: "Acme" },
    { line_no: 2, account_id: 3, account_code: "4101", account_name_th: "รายได้", account_name_en: "Sales", debit: "0.00", credit: "107.00", description: "note", ...nobody },
  ],
};
const BY_HAND = { source_type: "MANUAL", source_id: null, document_number: null, description: "March rent" };
const show = (over: Partial<JournalEntryDetail> = {}) => {
  entry = { ...ENTRY, ...over };
  return render(<EntryPage id={71} />);
};
const menu = async () => {
  const more = screen.queryByRole("button", { name: "More" });
  if (!more) return [];
  await userEvent.click(more);
  return screen.getAllByRole("menuitem").map((m) => m.textContent);
};

beforeEach(() => {
  asked.mockClear();
  me.role = "ADMIN";
  links = [];
  history = [];
  resetTrail();
  window.sessionStorage.clear();
});

describe("EntryPage", () => {
  it("shows both sides, whose account it is, and what they come to", () => {
    show();
    expect(screen.getByRole("heading", { level: 1, name: "JV-2026-0071" })).toBeInTheDocument();
    expect(within(screen.getByRole("table")).getAllByRole("row").map((r) => r.textContent)).toEqual([
      "AccountDebitCredit", "1110ReceivablesAcme107.00", "4101Salesnote107.00", "Total107.00107.00",
    ]);
    expect(screen.queryByRole("list", { name: "Status of the document" })).toBeNull(); // posted in one go
  });

  it("one from a document leads there, and is put right there: its files are there too", async () => {
    show();
    expect(screen.getByText("Posted by the system from: Invoice. If it is wrong, correct it there.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "INV-2026-0005" })).toHaveAttribute("href", "/invoices/5");
    expect(screen.queryByTestId("files")).toBeNull();
    expect(await menu()).toEqual([]);
  });

  it("one from a document without a page leads to its list, or nowhere", () => {
    const { unmount } = show({ source_type: "GOODS_RECEIPT", source_id: 3, document_number: "PO-1" });
    expect(screen.getByRole("link", { name: "PO-1" })).toHaveAttribute("href", "/purchase-orders?search=PO-1");
    unmount();
    show({ source_type: "STOCK_IN", source_id: 3, document_number: "SKU-1" });
    expect(screen.getByText("SKU-1")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "SKU-1" })).toBeNull();
  });

  it("one made by hand can be copied or reversed, and has its own files", async () => {
    show(BY_HAND);
    expect(screen.getByText(/A posted entry can't be edited/)).toBeInTheDocument();
    expect(screen.getByTestId("files")).toHaveTextContent("JOURNAL_ENTRY 71");
    expect(screen.queryByText("Document")).toBeNull();
    expect(await menu()).toEqual(["Copy to a new entry", "Reverse"]);
  });

  it("a reversed one says by what, links to it, and can only be copied", async () => {
    links = [{ kind: "JOURNAL_ENTRY", id: 72, number: "JV-2026-0072", status: "POSTED", amount: "107.00", balance: null, payment_status: null, is_overdue: false, due_date: null }];
    show({ ...BY_HAND, reversed_by_entry_number: "JV-2026-0072" });
    expect(screen.getByText("Reversed", { selector: "header span" })).toBeInTheDocument();
    expect(screen.getByText("Reversed by JV-2026-0072. The two cancel each other out.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /JV-2026-0072/ })).toHaveAttribute("href", "/journal/72");
    expect(await menu()).toEqual(["Copy to a new entry"]);
  });

  it("a reversal says what it reverses, and why, and offers nothing more", async () => {
    show({ ...BY_HAND, reverses_entry_number: "JV-2026-0070", description: "Reversal of JV-2026-0070: wrong month" });
    expect(screen.getByText("Reversal", { selector: "header span" })).toBeInTheDocument();
    expect(screen.getByText("Reverses JV-2026-0070: wrong month")).toBeInTheDocument();
    expect(await menu()).toEqual([]);
  });

  it("the opening balances are changed on their own page", async () => {
    show({ ...BY_HAND, source_type: "OPENING_BALANCE" });
    expect(screen.getByRole("link", { name: "Opening balances" })).toHaveAttribute("href", "/accounting-setup?tab=opening");
    expect(await menu()).toEqual([]);
  });

  it("is for admins only: nobody else's page asks for it", () => {
    me.role = "WAREHOUSE";
    show();
    expect(screen.queryByText("JV-2026-0071")).toBeNull();
    expect(asked).not.toHaveBeenCalledWith(71);
  });

  it("is in Thai", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    try {
      entry = ENTRY;
      render(
        <LanguageProvider initialLocale="th">
          <EntryPage id={71} />
        </LanguageProvider>,
      );
      expect(screen.getByText("ลูกหนี้")).toBeInTheDocument();
      expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["บัญชี", "เดบิต", "เครดิต"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
