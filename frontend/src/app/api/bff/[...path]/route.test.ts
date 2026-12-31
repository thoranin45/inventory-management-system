import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
// P0-A5: the upstream FastAPI client, mocked so a test sees exactly what the proxy forwards.
vi.mock("@/lib/api/server", () => ({ getSessionToken: vi.fn(), rawRequest: vi.fn(), withUpstreamTimeout: vi.fn() }));

import { ApiError, TIMEOUT_MESSAGE } from "@/lib/api/errors";
import { rawRequest } from "@/lib/api/server";
import { applyCachePolicy, GET, isAllowed, POST } from "./route";

/**
 * Phase 14A — the BFF allow-list is the second gate (after backend role
 * checks) that scopes exactly which FastAPI routes the browser can reach.
 * No dedicated test existed for this mechanism before; this covers the new
 * Stock-Out entries plus a couple of pre-existing ones as a regression
 * anchor, and confirms the obvious negative cases (wrong method, unlisted
 * path, a path that merely starts with an allowed prefix) still 404.
 */
describe("BFF allow-list", () => {
  it("allows POST stock/out-fifo and stock/out-fefo", () => {
    expect(isAllowed("POST", "stock/out-fifo")).toBe(true);
    expect(isAllowed("POST", "stock/out-fefo")).toBe(true);
  });

  it("GL4: attached files can be listed, added, read and removed, nothing else", () => {
    expect(isAllowed("GET", "attachments")).toBe(true);
    expect(isAllowed("POST", "attachments")).toBe(true);
    expect(isAllowed("POST", "attachments/slip")).toBe(true);
    expect(isAllowed("GET", "attachments/slip")).toBe(false);
    expect(isAllowed("GET", "attachments/12/file")).toBe(true);
    expect(isAllowed("DELETE", "attachments/12")).toBe(true);
    expect(isAllowed("GET", "attachments/12")).toBe(false);
    expect(isAllowed("PUT", "attachments/12")).toBe(false);
    expect(isAllowed("DELETE", "attachments")).toBe(false);
    expect(isAllowed("DELETE", "attachments/12/file")).toBe(false);
  });

  it("allows the register, pay runs and slips, and nothing wider", () => {
    for (const [method, path] of [
      ["GET", "payroll/access"], ["POST", "payroll/access/claim"], ["GET", "payroll/employees"], ["POST", "payroll/employees"], ["GET", "payroll/employees/3"],
      ["PUT", "payroll/employees/3"], ["DELETE", "payroll/employees/3"], ["POST", "payroll/employees/3/rates"], ["DELETE", "payroll/employees/3/rates/8"],
      ["GET", "payroll/candidates"], ["GET", "payroll/rules"], ["POST", "payroll/rules"], ["POST", "payroll/rules/2/check"], ["DELETE", "payroll/rules/2"], ["GET", "payroll/filings"], ["POST", "payroll/filings"], ["DELETE", "payroll/filings/2"],
      ["GET", "payroll/filings/PND1A/2026-01-01/file"], ["GET", "payroll/certificates/2026/3"], ["GET", "payroll/runs"], ["POST", "payroll/runs"], ["GET", "payroll/runs/4"], ["PUT", "payroll/runs/4"], ["DELETE", "payroll/runs/4"],
      ["POST", "payroll/runs/4/confirm"], ["POST", "payroll/runs/4/reopen"], ["POST", "payroll/runs/4/pay"], ["POST", "payroll/runs/4/void"], ["GET", "payroll/runs/4/items/9/slip"],
    ]) expect(isAllowed(method, path), `${method} ${path}`).toBe(true);
    for (const [method, path] of [
      ["GET", "payroll"], ["DELETE", "payroll/access"], ["PATCH", "payroll/employees/3"], ["GET", "payroll/employees/3/rates"], ["POST", "payroll/runs/4/delete"],
      ["GET", "payroll/runs/4/items"], ["PUT", "payroll/filings/2"], ["GET", "payroll/filings/CERT/2026-01-01/file"], ["GET", "payroll/certificates/2026"], ["PUT", "payroll/rules/2"], ["POST", "payroll/rules/2"], ["POST", "payroll/runs/4/items/9/slip"], ["GET", "payroll/runs/x"],
    ]) expect(isAllowed(method, path), `${method} ${path}`).toBe(false);
  });

  it("I6: allows the bank statement routes and nothing wider", () => {
    for (const [method, path] of [
      ["GET", "bank/accounts"], ["POST", "bank/accounts"], ["PUT", "bank/accounts/3"],
      ["GET", "bank/accounts/3/statements"], ["POST", "bank/accounts/3/statements"], ["POST", "bank/accounts/3/statements/preview"],
      ["POST", "bank/accounts/3/auto-match"], ["DELETE", "bank/statements/8"], ["GET", "bank/transactions"], ["GET", "bank/transactions/12"],
      ["POST", "bank/transactions/12/match"], ["POST", "bank/transactions/12/ignore"], ["POST", "bank/transactions/12/reopen"],
    ]) expect(isAllowed(method, path), `${method} ${path}`).toBe(true);
    for (const [method, path] of [
      ["DELETE", "bank/accounts/3"], ["DELETE", "bank/transactions/12"], ["PUT", "bank/transactions/12"], ["GET", "bank/statements/8"],
      ["GET", "bank/accounts/3/statements/preview"], ["POST", "bank/transactions/12/delete"], ["POST", "bank/transactions/abc/match"],
    ]) expect(isAllowed(method, path), `${method} ${path}`).toBe(false);
  });

  it("F0b: allows GET and PUT company-profile only", () => {
    expect(isAllowed("GET", "company-profile")).toBe(true);
    expect(isAllowed("PUT", "company-profile")).toBe(true);
    expect(isAllowed("POST", "company-profile")).toBe(false);
    expect(isAllowed("DELETE", "company-profile")).toBe(false);
    expect(isAllowed("GET", "company-profile/1")).toBe(false);
  });

  it("I3: allows only GET of the PromptPay check QR", () => {
    expect(isAllowed("GET", "company-profile/promptpay-check")).toBe(true);
    expect(isAllowed("POST", "company-profile/promptpay-check")).toBe(false);
    expect(isAllowed("PUT", "company-profile/promptpay-check")).toBe(false);
    expect(isAllowed("GET", "company-profile/promptpay-check/1")).toBe(false);
  });

  it("G2: allows the user-management routes and nothing wider", () => {
    expect(isAllowed("GET", "users")).toBe(true);
    expect(isAllowed("POST", "users")).toBe(true);
    expect(isAllowed("PATCH", "users/7")).toBe(true);
    expect(isAllowed("POST", "users/7/reset-password")).toBe(true);
    expect(isAllowed("GET", "users/7")).toBe(false);
    expect(isAllowed("PUT", "users/7")).toBe(false);
    expect(isAllowed("DELETE", "users/7")).toBe(false);
    expect(isAllowed("PATCH", "users")).toBe(false);
    expect(isAllowed("PATCH", "users/abc")).toBe(false);
    expect(isAllowed("GET", "users/7/reset-password")).toBe(false);
    // Your own password changes through /api/auth/change-password, never the proxy.
    expect(isAllowed("POST", "auth/change-password")).toBe(false);
  });

  it("packs and cartons of a product: only the list as a whole is replaced", () => {
    expect(isAllowed("PUT", "products/7/units")).toBe(true);
    expect(isAllowed("POST", "products/7/units")).toBe(false);
    expect(isAllowed("DELETE", "products/7/units/2")).toBe(false);
    expect(isAllowed("PUT", "products/abc/units")).toBe(false);
  });

  it("Excel import: allows template, preview and commit for the four kinds only", () => {
    for (const kind of ["products", "customers", "suppliers", "opening_stock"]) {
      expect(isAllowed("GET", `imports/${kind}/template`)).toBe(true);
      expect(isAllowed("POST", `imports/${kind}/preview`)).toBe(true);
      expect(isAllowed("POST", `imports/${kind}/commit`)).toBe(true);
      expect(isAllowed("POST", `imports/${kind}/template`)).toBe(false);
      expect(isAllowed("GET", `imports/${kind}/preview`)).toBe(false);
    }
    expect(isAllowed("POST", "imports/orders/commit")).toBe(false);
    expect(isAllowed("POST", "imports/products/commit/extra")).toBe(false);
    expect(isAllowed("GET", "imports")).toBe(false);
  });

  it("F1b: allows the quotation routes and nothing wider", () => {
    expect(isAllowed("GET", "quotations")).toBe(true);
    expect(isAllowed("POST", "quotations")).toBe(true);
    expect(isAllowed("GET", "quotations/12")).toBe(true);
    expect(isAllowed("PUT", "quotations/12")).toBe(true);
    expect(isAllowed("DELETE", "quotations/12")).toBe(true);
    for (const action of ["issue", "accept", "reject", "void", "revise", "convert"]) {
      expect(isAllowed("POST", `quotations/12/${action}`)).toBe(true);
      expect(isAllowed("GET", `quotations/12/${action}`)).toBe(false);
    }
    expect(isAllowed("GET", "quotations/12/pdf")).toBe(true);
    expect(isAllowed("POST", "quotations/12/pdf")).toBe(false);
    expect(isAllowed("POST", "quotations/12/delete")).toBe(false);
    expect(isAllowed("PUT", "quotations")).toBe(false);
    expect(isAllowed("GET", "quotations/abc")).toBe(false);
  });

  it("F2b: allows the invoice and adjustment-note routes and nothing wider", () => {
    for (const base of ["invoices", "adjustment-notes"]) {
      expect(isAllowed("GET", base)).toBe(true);
      expect(isAllowed("POST", base)).toBe(true);
      expect(isAllowed("GET", `${base}/7`)).toBe(true);
      expect(isAllowed("PUT", `${base}/7`)).toBe(true);
      expect(isAllowed("DELETE", `${base}/7`)).toBe(true);
      expect(isAllowed("POST", `${base}/7/issue`)).toBe(true);
      expect(isAllowed("POST", `${base}/7/void`)).toBe(true);
      expect(isAllowed("GET", `${base}/7/pdf`)).toBe(true);
      expect(isAllowed("POST", `${base}/7/accept`)).toBe(false);
      expect(isAllowed("PUT", base)).toBe(false);
      expect(isAllowed("GET", `${base}/x`)).toBe(false);
    }
    expect(isAllowed("GET", "invoices/revenue-summary")).toBe(true);
    expect(isAllowed("POST", "invoices/revenue-summary")).toBe(false);
  });

  it("UI pack 3c: allows reading the purchase order PDF and nothing wider", () => {
    expect(isAllowed("GET", "purchase-orders/7/pdf")).toBe(true);
    expect(isAllowed("POST", "purchase-orders/7/pdf")).toBe(false);
    expect(isAllowed("GET", "purchase-orders/7/pdf/extra")).toBe(false);
    expect(isAllowed("GET", "purchase-orders/x/pdf")).toBe(false);
  });

  it("allows the history and the notes of a document with a page, and nothing wider", () => {
    for (const type of ["SALES_ORDER", "PURCHASE_ORDER", "QUOTATION", "INVOICE", "ADJUSTMENT_NOTE", "BILLING_NOTE", "PAYMENT_RECEIPT", "SUPPLIER_BILL", "PAYMENT_VOUCHER", "TRANSFER", "STOCK_ADJUSTMENT", "JOURNAL_ENTRY"]) {
      expect(isAllowed("GET", `documents/${type}/7/trail`)).toBe(true);
      expect(isAllowed("POST", `documents/${type}/7/notes`)).toBe(true);
      expect(isAllowed("POST", `documents/${type}/7/trail`)).toBe(false);
      expect(isAllowed("GET", `documents/${type}/7/notes`)).toBe(false);
      expect(isAllowed("DELETE", `documents/${type}/7/notes`)).toBe(false);
      expect(isAllowed("GET", `documents/${type}/x/trail`)).toBe(false);
    }
    expect(isAllowed("GET", "documents/COUNTER_SALE/7/trail")).toBe(false);
    expect(isAllowed("GET", "documents/INVOICES/7/trail")).toBe(false);
    expect(isAllowed("GET", "documents/INVOICE/7/trail/extra")).toBe(false);
  });

  it("F3b: allows receipts, billing notes and AR aging and nothing wider", () => {
    expect(isAllowed("GET", "payment-receipts")).toBe(true);
    expect(isAllowed("POST", "payment-receipts")).toBe(true);
    expect(isAllowed("GET", "payment-receipts/7")).toBe(true);
    expect(isAllowed("POST", "payment-receipts/7/void")).toBe(true);
    expect(isAllowed("GET", "payment-receipts/7/pdf")).toBe(true);
    expect(isAllowed("PUT", "payment-receipts/7")).toBe(false);
    expect(isAllowed("DELETE", "payment-receipts/7")).toBe(false);
    expect(isAllowed("POST", "payment-receipts/7/issue")).toBe(false);
    for (const action of ["issue", "void"]) expect(isAllowed("POST", `billing-notes/7/${action}`)).toBe(true);
    for (const method of ["GET", "PUT", "DELETE"]) expect(isAllowed(method, "billing-notes/7")).toBe(true);
    expect(isAllowed("GET", "billing-notes/7/pdf")).toBe(true);
    expect(isAllowed("POST", "billing-notes/7/accept")).toBe(false);
    expect(isAllowed("GET", "invoices/ar-aging")).toBe(true);
    expect(isAllowed("GET", "invoices/ar-aging/export")).toBe(true);
    expect(isAllowed("POST", "invoices/ar-aging")).toBe(false);
    expect(isAllowed("GET", "invoices/gross-profit")).toBe(true);
    expect(isAllowed("GET", "invoices/gross-profit/export")).toBe(true);
    expect(isAllowed("POST", "invoices/gross-profit")).toBe(false);
  });

  it("I1: allows the document email routes and nothing wider", () => {
    expect(isAllowed("GET", "integrations/email/defaults")).toBe(true);
    expect(isAllowed("GET", "integrations/email/messages")).toBe(true);
    expect(isAllowed("POST", "integrations/email/send")).toBe(true);
    expect(isAllowed("POST", "integrations/email/test")).toBe(true);
    expect(isAllowed("POST", "integrations/email/defaults")).toBe(false);
    expect(isAllowed("GET", "integrations/email/send")).toBe(false);
    expect(isAllowed("DELETE", "integrations/email/messages")).toBe(false);
    expect(isAllowed("POST", "integrations/email/send/1")).toBe(false);
  });

  it("I2: allows the LINE admin routes and nothing wider; the webhook and links stay out of the BFF", () => {
    expect(isAllowed("GET", "integrations/line/customers/3")).toBe(true);
    expect(isAllowed("POST", "integrations/line/customers/3/link-code")).toBe(true);
    expect(isAllowed("DELETE", "integrations/line/customers/3/link")).toBe(true);
    expect(isAllowed("GET", "integrations/line/defaults")).toBe(true);
    expect(isAllowed("GET", "integrations/line/messages")).toBe(true);
    expect(isAllowed("POST", "integrations/line/send")).toBe(true);
    expect(isAllowed("GET", "integrations/line/document-links")).toBe(true);
    expect(isAllowed("POST", "integrations/line/document-links/12/revoke")).toBe(true);
    expect(isAllowed("GET", "integrations/line/customers/abc")).toBe(false);
    expect(isAllowed("DELETE", "integrations/line/customers/3/link-code")).toBe(false);
    expect(isAllowed("POST", "integrations/line/defaults")).toBe(false);
    expect(isAllowed("DELETE", "integrations/line/document-links/12")).toBe(false);
    expect(isAllowed("POST", "line/webhook")).toBe(false);
    expect(isAllowed("DELETE", "integrations/messenger/customers/3/link")).toBe(true);
    expect(isAllowed("DELETE", "integrations/messenger/customers/3")).toBe(false);
    expect(isAllowed("POST", "messenger/webhook")).toBe(false);
    expect(isAllowed("POST", "public/messenger-login")).toBe(false);
    expect(isAllowed("GET", "public/documents/1-abc")).toBe(false);
  });

  it("GL0: allows the chart of accounts and fiscal years and nothing wider", () => {
    expect(isAllowed("GET", "gl/accounts")).toBe(true);
    expect(isAllowed("POST", "gl/accounts")).toBe(true);
    expect(isAllowed("POST", "gl/accounts/template")).toBe(true);
    expect(isAllowed("PUT", "gl/accounts/3")).toBe(true);
    expect(isAllowed("DELETE", "gl/accounts/3")).toBe(true);
    expect(isAllowed("GET", "gl/fiscal-years")).toBe(true);
    expect(isAllowed("POST", "gl/fiscal-years")).toBe(true);
    expect(isAllowed("DELETE", "gl/fiscal-years/3")).toBe(true);
    expect(isAllowed("DELETE", "gl/accounts")).toBe(false);
    expect(isAllowed("PUT", "gl/accounts/template")).toBe(false);
    expect(isAllowed("PUT", "gl/fiscal-years/3")).toBe(false);
  });

  it("allows the everyday entries and nothing wider", () => {
    expect(isAllowed("GET", "gl/quick-entries")).toBe(true);
    expect(isAllowed("POST", "gl/quick-entries")).toBe(true);
    expect(isAllowed("POST", "gl/quick-entries/suggested")).toBe(true);
    expect(isAllowed("PUT", "gl/quick-entries/3")).toBe(true);
    expect(isAllowed("DELETE", "gl/quick-entries/3")).toBe(true);
    expect(isAllowed("DELETE", "gl/quick-entries")).toBe(false);
    expect(isAllowed("PUT", "gl/quick-entries/suggested")).toBe(false);
  });

  it("GL2: allows manual entries, opening balances and closing and nothing wider", () => {
    expect(isAllowed("POST", "gl/journal-entries")).toBe(true);
    expect(isAllowed("POST", "gl/journal-entries/3/reverse")).toBe(true);
    expect(isAllowed("GET", "gl/opening-balances")).toBe(true);
    expect(isAllowed("PUT", "gl/opening-balances")).toBe(true);
    expect(isAllowed("GET", "gl/opening-balances/suggestion")).toBe(true);
    expect(isAllowed("DELETE", "gl/opening-balances/3")).toBe(true);
    expect(isAllowed("GET", "gl/periods/3/close-check")).toBe(true);
    expect(isAllowed("POST", "gl/periods/3/close")).toBe(true);
    expect(isAllowed("POST", "gl/periods/3/reopen")).toBe(true);
    expect(isAllowed("POST", "gl/postings/3/move")).toBe(true);
    expect(isAllowed("DELETE", "gl/journal-entries/3")).toBe(false);
    expect(isAllowed("POST", "gl/journal-entries/x/reverse")).toBe(false);
    expect(isAllowed("DELETE", "gl/opening-balances")).toBe(false);
    expect(isAllowed("PUT", "gl/periods/3")).toBe(false);
  });

  it("GL3: allows reading the reports and nothing wider", () => {
    for (const name of ["trial-balance", "profit-and-loss", "balance-sheet", "ledger", "vat", "withholding-tax", "export"]) {
      expect(isAllowed("GET", `gl/reports/${name}`)).toBe(true);
      expect(isAllowed("POST", `gl/reports/${name}`)).toBe(false);
    }
    expect(isAllowed("GET", "gl/reports")).toBe(false);
    expect(isAllowed("GET", "gl/reports/other")).toBe(false);
    expect(isAllowed("GET", "gl/reports/vat/1")).toBe(false);
  });

  it("GL1: allows posting rules, catching up and reading the journal and nothing wider", () => {
    expect(isAllowed("GET", "gl/posting-setup")).toBe(true);
    expect(isAllowed("PUT", "gl/posting-setup/settings")).toBe(true);
    expect(isAllowed("POST", "gl/posting-setup/default-rules")).toBe(true);
    expect(isAllowed("PUT", "gl/posting-setup/rules/TRADE_RECEIVABLE")).toBe(true);
    expect(isAllowed("GET", "gl/postings")).toBe(true);
    expect(isAllowed("GET", "gl/postings/status")).toBe(true);
    expect(isAllowed("POST", "gl/postings/run")).toBe(true);
    expect(isAllowed("GET", "gl/documents/INVOICE/3")).toBe(true);
    expect(isAllowed("GET", "gl/journal-entries")).toBe(true);
    expect(isAllowed("GET", "gl/journal-entries/3")).toBe(true);
    expect(isAllowed("PUT", "gl/journal-entries/3")).toBe(false);
    expect(isAllowed("DELETE", "gl/journal-entries/3")).toBe(false);
    expect(isAllowed("DELETE", "gl/posting-setup/rules/SALES")).toBe(false);
    expect(isAllowed("PUT", "gl/posting-setup/rules/../settings")).toBe(false);
  });

  it("I0: allows the integrations routes and nothing wider", () => {
    expect(isAllowed("GET", "integrations/status")).toBe(true);
    expect(isAllowed("GET", "integrations/webhooks")).toBe(true);
    expect(isAllowed("POST", "integrations/webhooks")).toBe(true);
    expect(isAllowed("PATCH", "integrations/webhooks/3")).toBe(true);
    expect(isAllowed("DELETE", "integrations/webhooks/3")).toBe(true);
    expect(isAllowed("POST", "integrations/webhooks/3/rotate-secret")).toBe(true);
    expect(isAllowed("POST", "integrations/webhooks/3/test")).toBe(true);
    expect(isAllowed("GET", "integrations/outbox")).toBe(true);
    expect(isAllowed("POST", "integrations/outbox/12/retry")).toBe(true);
    expect(isAllowed("GET", "integrations/webhooks/3")).toBe(false);
    expect(isAllowed("PUT", "integrations/webhooks/3")).toBe(false);
    expect(isAllowed("DELETE", "integrations/webhooks")).toBe(false);
    expect(isAllowed("PATCH", "integrations/webhooks/abc")).toBe(false);
    expect(isAllowed("GET", "integrations/outbox/12")).toBe(false);
    expect(isAllowed("DELETE", "integrations/outbox/12")).toBe(false);
    expect(isAllowed("POST", "integrations/status")).toBe(false);
  });

  it("C1: allows changing an order's ship-to and nothing wider", () => {
    expect(isAllowed("PUT", "sales-orders/7/ship-to")).toBe(true);
    expect(isAllowed("GET", "sales-orders/7/packing-slip/pdf")).toBe(true);
    expect(isAllowed("GET", "sales-orders/7/shipping-label/pdf")).toBe(true);
    expect(isAllowed("GET", "sales-orders/7/other/pdf")).toBe(false);
    // one worker per order
    expect(isAllowed("POST", "sales-orders/7/fulfillment/release")).toBe(true);
    expect(isAllowed("POST", "sales-orders/7/fulfillment/takeover")).toBe(true);
    expect(isAllowed("POST", "sales-orders/7/fulfillment/claim")).toBe(false);
    expect(isAllowed("GET", "sales-orders/7/fulfillment/release")).toBe(false);
    expect(isAllowed("POST", "sales-orders/7/ship-to")).toBe(false);
    expect(isAllowed("GET", "sales-orders/7/ship-to")).toBe(false);
    expect(isAllowed("PUT", "sales-orders/abc/ship-to")).toBe(false);
  });

  it("allows writing a draft again, its details and its courier, and asking what is left to sell", () => {
    for (const path of ["sales-orders/7", "sales-orders/7/details", "sales-orders/7/delivery"]) {
      expect(isAllowed("PUT", path), path).toBe(true);
      expect(isAllowed("DELETE", path), path).toBe(false);
    }
    expect(isAllowed("GET", "sales-orders/availability")).toBe(true);
    expect(isAllowed("PUT", "sales-orders/availability")).toBe(false);
    for (const method of ["PUT", "DELETE"]) expect(isAllowed(method, "sales-orders/7/paid")).toBe(true);
    expect(isAllowed("DELETE", "sales-orders/7")).toBe(false);
    expect(isAllowed("PUT", "sales-orders/7/details/1")).toBe(false);
    expect(isAllowed("PUT", "sales-orders")).toBe(false);
  });

  it("allows the news of an order to its customer in LINE, each kind by name", () => {
    expect(isAllowed("GET", "sales-orders/7/line")).toBe(true);
    for (const kind of ["total", "shipped"]) expect(isAllowed("POST", `sales-orders/7/line/${kind}`)).toBe(true);
    expect(isAllowed("POST", "sales-orders/7/line/short")).toBe(false);
    expect(isAllowed("POST", "sales-orders/7/line")).toBe(false);
    expect(isAllowed("GET", "chat-orders/7/line")).toBe(true);
    expect(isAllowed("POST", "chat-orders/7/line-short")).toBe(true);
    expect(isAllowed("POST", "chat-orders/7/line")).toBe(false);
  });

  it("allows units and brands and nothing below them", () => {
    for (const path of ["units", "brands"]) {
      expect(isAllowed("GET", path)).toBe(true);
      expect(isAllowed("POST", path)).toBe(true);
      expect(isAllowed("PUT", `${path}/3`)).toBe(true);
      expect(isAllowed("DELETE", `${path}/3`)).toBe(true);
      expect(isAllowed("GET", `${path}/3/products`)).toBe(false);
      expect(isAllowed("PUT", path)).toBe(false);
    }
  });

  it("allows warehouses and locations to be added and changed, never deleted", () => {
    expect(isAllowed("GET", "warehouses")).toBe(true);
    expect(isAllowed("POST", "warehouses")).toBe(true);
    expect(isAllowed("PUT", "warehouses/3")).toBe(true);
    expect(isAllowed("POST", "warehouses/3/locations")).toBe(true);
    expect(isAllowed("PUT", "warehouses/3/locations/5")).toBe(true);
    expect(isAllowed("DELETE", "warehouses/3")).toBe(false);
    expect(isAllowed("DELETE", "warehouses/3/locations/5")).toBe(false);
    expect(isAllowed("PUT", "warehouses")).toBe(false);
  });

  it("allows chat orders and their keys, but never handing one in", () => {
    expect(isAllowed("GET", "chat-orders")).toBe(true);
    expect(isAllowed("GET", "chat-orders/7")).toBe(true);
    for (const step of ["sales-order", "dismiss", "reopen"]) expect(isAllowed("POST", `chat-orders/7/${step}`)).toBe(true);
    for (const method of ["GET", "POST"]) expect(isAllowed(method, "integrations/api-keys")).toBe(true);
    expect(isAllowed("DELETE", "integrations/api-keys/3")).toBe(true);
    expect(isAllowed("POST", "chat-orders")).toBe(false);
    expect(isAllowed("DELETE", "chat-orders/7")).toBe(false);
    expect(isAllowed("POST", "public/chat-orders")).toBe(false);
  });

  it("allows reading and answering payment notices, but never sending one", () => {
    for (const path of ["payment-notices", "payment-notices/7", "payment-notices/7/slip"]) expect(isAllowed("GET", path)).toBe(true);
    for (const step of ["paid", "receipt", "refuse"]) expect(isAllowed("POST", `payment-notices/7/${step}`)).toBe(true);
    for (const path of ["payment-notices", "payment-notices/7", "payment-notices/7/slip", "public/shop-payments", "public/shop-bills/link"]) expect(isAllowed("POST", path)).toBe(false);
    expect(isAllowed("DELETE", "payment-notices/7")).toBe(false);
    expect(isAllowed("GET", "public/shop-bills")).toBe(false);
  });

  it("allows the counter's own calls and nothing next to them", () => {
    for (const read of ["start", "products", "basket", "customers", "payment-qr", "recent", "sale", "7/receipt", "refunds/7/slip"]) expect(isAllowed("GET", `counter-sales/${read}`)).toBe(true);
    for (const path of ["counter-sales", "counter-sales/approvals", "counter-sales/7/refunds", "counter-shifts", "counter-shifts/mine/cash", "counter-shifts/7/close"]) expect(isAllowed("POST", path)).toBe(true);
    for (const path of ["counter-sales/quick", "counter-sales/settings"]) expect(isAllowed("PUT", path)).toBe(true);
    for (const path of ["counter-shifts", "counter-shifts/7"]) expect(isAllowed("GET", path)).toBe(true);
    for (const path of ["counter-sales/7", "counter-sales/refunds", "counter-sales/refunds/7/refunds", "counter-shifts/7", "counter-shifts/mine"]) expect(isAllowed("POST", path)).toBe(false);
    for (const path of ["counter-sales", "counter-sales/7", "counter-sales/receipt", "counter-sales/quick", "counter-sales/7/refunds", "counter-sales/approvals"]) expect(isAllowed("GET", path)).toBe(false);
    for (const method of ["PUT", "PATCH", "DELETE"]) for (const path of ["counter-sales/7", "counter-shifts/7", "counter-sales/refunds/7"]) expect(isAllowed(method, path)).toBe(false);
  });

  it("allows the F5 accounting pack reads only", () => {
    expect(isAllowed("GET", "accounting-pack")).toBe(true);
    expect(isAllowed("GET", "accounting-pack/export")).toBe(true);
    expect(isAllowed("POST", "accounting-pack")).toBe(false);
    expect(isAllowed("GET", "accounting-pack/other")).toBe(false);
  });

  it("allows the F4b payables endpoints and nothing broader", () => {
    for (const path of ["supplier-bills", "supplier-bills/ap-aging", "supplier-bills/ap-aging/export", "supplier-bills/po-lines",
      "supplier-bills/billable-pos", "supplier-bills/expense-accounts", "supplier-bills/4", "payment-vouchers", "payment-vouchers/2", "payment-vouchers/2/pdf"]) {
      expect(isAllowed("GET", path), path).toBe(true);
    }
    expect(isAllowed("POST", "supplier-bills")).toBe(true);
    expect(isAllowed("PUT", "supplier-bills/4")).toBe(true);
    expect(isAllowed("DELETE", "supplier-bills/4")).toBe(true);
    expect(isAllowed("POST", "supplier-bills/4/issue")).toBe(true);
    expect(isAllowed("POST", "supplier-bills/4/void")).toBe(true);
    expect(isAllowed("POST", "payment-vouchers")).toBe(true);
    expect(isAllowed("POST", "payment-vouchers/2/void")).toBe(true);
    expect(isAllowed("DELETE", "payment-vouchers/2")).toBe(false);
    expect(isAllowed("PUT", "payment-vouchers/2")).toBe(false);
    expect(isAllowed("POST", "supplier-bills/4/pdf")).toBe(false);
    expect(isAllowed("GET", "supplier-bills/ap-aging/other")).toBe(false);
    expect(isAllowed("GET", "sales-orders/7/invoice")).toBe(false); // retired in F3a
  });

  it("still allows the pre-existing Stock-In routes (regression)", () => {
    expect(isAllowed("POST", "stock/in")).toBe(true);
    expect(isAllowed("POST", "batches")).toBe(true);
  });

  it("rejects the wrong HTTP method on an otherwise-allowed path", () => {
    expect(isAllowed("GET", "stock/out-fifo")).toBe(false);
    expect(isAllowed("DELETE", "stock/out-fefo")).toBe(false);
  });

  it("rejects an unlisted stock path", () => {
    // Phase 14B retired /stock/adjust at the backend (always 409); the BFF
    // never allowed it either, before or after — this stays false.
    expect(isAllowed("POST", "stock/adjust")).toBe(false);
  });

  it("rejects a path that only starts with an allowed segment", () => {
    expect(isAllowed("POST", "stock/out-fifo/extra")).toBe(false);
    expect(isAllowed("POST", "stock/out-fifo-legacy")).toBe(false);
  });

  it("allows GET warehouses (Phase 14B directory)", () => {
    expect(isAllowed("GET", "warehouses")).toBe(true);
  });

  it("allows the Stock Adjustment Request create/list/detail/cancel routes", () => {
    expect(isAllowed("POST", "stock-adjustment-requests")).toBe(true);
    expect(isAllowed("GET", "stock-adjustment-requests")).toBe(true);
    expect(isAllowed("GET", "stock-adjustment-requests/42")).toBe(true);
    expect(isAllowed("POST", "stock-adjustment-requests/42/cancel")).toBe(true);
  });

  it("allows approve/reject (admin-gated at the backend, not here)", () => {
    expect(isAllowed("POST", "stock-adjustment-requests/42/approve")).toBe(true);
    expect(isAllowed("POST", "stock-adjustment-requests/42/reject")).toBe(true);
  });

  it("rejects method/path confusion on the new routes", () => {
    expect(isAllowed("DELETE", "stock-adjustment-requests/42")).toBe(false);
    expect(isAllowed("GET", "stock-adjustment-requests/42/approve")).toBe(false);
    expect(isAllowed("POST", "stock-adjustment-requests/abc/approve")).toBe(false);
    expect(isAllowed("POST", "stock-adjustment-requests/42/approve/extra")).toBe(false);
  });

  it("Phase 14C: exposes only the paginated ledger collection", () => {
    expect(isAllowed("GET", "inventory-movements")).toBe(true);
    expect(isAllowed("GET", "inventory-movements/daily")).toBe(true);
    // Unbounded bare-array sub-routes stay unreachable from the browser.
    expect(isAllowed("GET", "inventory-movements/product/1")).toBe(false);
    expect(isAllowed("GET", "inventory-movements/reference/STOCK_ADJUSTMENT_REQUEST/1")).toBe(false);
    expect(isAllowed("POST", "inventory-movements")).toBe(false);
    // Not exposed before 14C either: unbounded stock history.
    expect(isAllowed("GET", "stock/history")).toBe(false);
  });
});

describe("BFF cache policy (Phase 14C, D9)", () => {
  it("marks every proxied API response private, no-store", () => {
    for (const path of ["inventory-movements", "dashboard/recent-transactions", "stock-adjustment-requests/1"]) {
      const res = applyCachePolicy(path, new Response("{}", { headers: { "cache-control": "max-age=60" } }));
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
  });

  it("leaves shared product images cacheable", () => {
    const res = applyCachePolicy("uploads/products/a.png", new Response("x"));
    expect(res.headers.get("cache-control")).toBeNull();
  });
});

/**
 * P0-A5 — the Sales Return route through the real BFF handler, with only the
 * upstream client mocked. The drawer's replay safety depends on FastAPI seeing
 * the browser's Idempotency-Key unchanged on every send of the same intent.
 */
describe("BFF sales return — Idempotency-Key forwarding (P0-A5)", () => {
  const returnPath = ["sales-orders", "63", "return"];
  const ctx = (path: string[]) => ({ params: Promise.resolve({ path }) }) as Parameters<typeof POST>[1];
  const body = { items: [{ product_id: 3, quantity: "2" }, { product_id: 6, quantity: "1.25", reason: "torn" }] };
  const postReturn = (headers: Record<string, string>) =>
    new Request("http://localhost/api/bff/sales-orders/63/return", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const upstream = (status: number, text: string, requestId: string) =>
    new Response(text, { status, headers: { "content-type": "application/json", "x-request-id": requestId } });
  const replyText = JSON.stringify({
    success: true,
    message: "Sales return completed",
    data: { sales_order_id: 63, so_number: "SO-000063", returned_items: [] },
  });

  beforeEach(() => {
    vi.mocked(rawRequest).mockReset();
  });

  it.each([
    "so-ret-0b5e2c1a-7d1f-4b7e-9a51-3f7c2a9d8e10", // the drawer's format
    "so-ret-A.b_c:D-9", // every character class the backend accepts
  ])("forwards the Idempotency-Key %s unchanged, with the body, and passes the reply through", async (key) => {
    vi.mocked(rawRequest).mockResolvedValue(upstream(200, replyText, "req-ret-1"));
    const res = await POST(postReturn({ "Idempotency-Key": key }), ctx(returnPath));
    expect(rawRequest).toHaveBeenCalledTimes(1);
    const [path, init] = vi.mocked(rawRequest).mock.calls[0];
    expect(path).toBe("/sales-orders/63/return");
    expect(init).toEqual(expect.objectContaining({ method: "POST", json: body, headers: { "idempotency-key": key } }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(replyText);
    expect(res.headers.get("x-request-id")).toBe("req-ret-1");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("forwards the same key unchanged on every retry of the same intent", async () => {
    vi.mocked(rawRequest).mockImplementation(async () => upstream(503, JSON.stringify({ success: false, message: "Service unavailable", errors: [] }), "req-503"));
    const key = "so-ret-retry-1";
    for (let i = 0; i < 3; i++) await POST(postReturn({ "Idempotency-Key": key }), ctx(returnPath));
    expect(rawRequest).toHaveBeenCalledTimes(3);
    for (const [, init] of vi.mocked(rawRequest).mock.calls) {
      expect(init?.headers).toEqual({ "idempotency-key": key });
      expect(init?.json).toEqual(body);
    }
  });

  it("never invents a key when the browser sent none", async () => {
    vi.mocked(rawRequest).mockResolvedValue(upstream(422, JSON.stringify({ success: false, message: "Validation error", errors: [] }), "req-422"));
    await POST(postReturn({}), ctx(returnPath));
    expect(rawRequest).toHaveBeenCalledWith("/sales-orders/63/return", expect.objectContaining({ headers: {} }));
  });

  it("returns an upstream 409 error envelope unchanged, so the drawer can classify its full message", async () => {
    const envelope = JSON.stringify({
      success: false,
      message: "Return quantity exceeds remaining returnable quantity for product 6. Remaining: 1.000",
      errors: [],
      request_id: "req-409",
    });
    vi.mocked(rawRequest).mockResolvedValue(upstream(409, envelope, "req-409"));
    const res = await POST(postReturn({ "Idempotency-Key": "so-ret-x" }), ctx(returnPath));
    expect(res.status).toBe(409);
    expect(await res.text()).toBe(envelope);
    expect(res.headers.get("x-request-id")).toBe("req-409");
  });

  it("refuses GET on the return path without calling upstream", async () => {
    const res = await GET(new Request("http://localhost/api/bff/sales-orders/63/return"), ctx(returnPath));
    expect(res.status).toBe(404);
    expect(rawRequest).not.toHaveBeenCalled();
  });
});

describe("BFF upstream timeout (S1)", () => {
  const ctx = (path: string[]) => ({ params: Promise.resolve({ path }) }) as Parameters<typeof POST>[1];
  const stockOut = () =>
    new Request("http://localhost/api/bff/stock/out-fifo", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "so-out-1" },
      body: JSON.stringify({ product_id: 1, quantity: "1.000" }),
    });

  beforeEach(() => {
    vi.mocked(rawRequest).mockReset();
  });

  it("answers 504 with no request id when FastAPI does not answer in time", async () => {
    vi.mocked(rawRequest).mockRejectedValue(ApiError.timeout());
    const res = await POST(stockOut(), ctx(["stock", "out-fifo"]));
    expect(res.status).toBe(504);
    // No request id: the browser must treat the outcome as unknown, not as "not applied".
    await expect(res.json()).resolves.toEqual({ success: false, message: TIMEOUT_MESSAGE });
  });

  it("answers 504 when the timeout hits while the body is still streaming", async () => {
    const slow = new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    vi.spyOn(slow, "text").mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError"));
    vi.mocked(rawRequest).mockResolvedValue(slow);
    const res = await POST(stockOut(), ctx(["stock", "out-fifo"]));
    expect(res.status).toBe(504);
    await expect(res.json()).resolves.toEqual({ success: false, message: TIMEOUT_MESSAGE });
  });

  it("keeps 502 for other transport failures", async () => {
    vi.mocked(rawRequest).mockRejectedValue(new TypeError("fetch failed"));
    const res = await POST(stockOut(), ctx(["stock", "out-fifo"]));
    expect(res.status).toBe(502);
  });
});

it("keeps the name of a text file: it is part of the Revenue Department's format", async () => {
  const named = 'attachment; filename="PND1_1_000000_2569_10_00_00.txt"';
  vi.mocked(rawRequest).mockResolvedValue(new Response("H|สำนักงานใหญ่\r\n", { headers: { "content-type": "text/plain; charset=utf-8", "content-disposition": named } }));
  const path = ["payroll", "filings", "PND1", "2026-10-01", "file"];
  const res = await GET(new Request(`http://localhost/api/bff/${path.join("/")}`), { params: Promise.resolve({ path }) });
  expect([res.headers.get("content-disposition"), await res.text()]).toEqual([named, "H|สำนักงานใหญ่\r\n"]);
});
