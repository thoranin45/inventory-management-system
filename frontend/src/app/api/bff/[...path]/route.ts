import { NextResponse } from "next/server";

import { ApiError, TIMEOUT_MESSAGE, isTimeout } from "@/lib/api/errors";
import { getSessionToken, rawRequest, withUpstreamTimeout } from "@/lib/api/server";
import { serverConfig } from "@/lib/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Generic authenticated proxy. Client components call `/api/bff/<fastapi path>`;
 * this handler attaches `Authorization: Bearer <token>` from the HttpOnly
 * cookie and forwards to FastAPI. The token is never visible to client JS.
 *
 * Allow-list keeps the proxy scoped to read endpoints the frontend actually
 * uses in Phase 1.
 */
const ALLOW: { method: string; pattern: RegExp }[] = [
  { method: "GET", pattern: /^dashboard\/summary$/ },
  { method: "GET", pattern: /^dashboard\/recent-transactions$/ },
  { method: "GET", pattern: /^attention\/summary$/ },
  { method: "GET", pattern: /^attention\/queues$/ },
  { method: "GET", pattern: /^attention\/bell$/ },
  { method: "GET", pattern: /^search$/ },
  { method: "GET", pattern: /^products$/ },
  { method: "GET", pattern: /^products\/\d+$/ },
  { method: "GET", pattern: /^stock-balances$/ },
  { method: "GET", pattern: /^stock-balances\/in-transit$/ },
  { method: "GET", pattern: /^stock-balances\/product\/\d+$/ },

  // Phase 12 — Stock In. Backend is warehouse+admin and enforces the
  // tracking invariant (batch product -> 409 on /stock/in; non-batch -> 409
  // on /batches). Phase 12C.0: both honour an optional Idempotency-Key
  // (forwarded below) so the Save-once Stock-In session cannot double-apply.
  { method: "POST", pattern: /^stock\/in$/ },
  { method: "POST", pattern: /^batches$/ },

  // Phase 14A — Stock Out (FIFO/FEFO). Backend is warehouse+admin; FIFO/FEFO
  // select batches algorithmically and only ever deduct from batch-linked
  // balances. Both honour an optional Idempotency-Key (forwarded below) so
  // the Save-once Stock-Out session cannot double-deduct.
  { method: "POST", pattern: /^stock\/out-fifo$/ },
  { method: "POST", pattern: /^stock\/out-fefo$/ },

  // Phase 14B — Stock Adjustment Request & Approval. Create/list/detail/cancel
  // are warehouse+admin; approve/reject are admin-only (backend-enforced).
  // CREATE and APPROVE both honour a mandatory Idempotency-Key (forwarded
  // below). GET /warehouses is the read-only directory this workflow needs.
  { method: "POST", pattern: /^stock-adjustment-requests$/ },
  { method: "GET", pattern: /^stock-adjustment-requests$/ },
  { method: "GET", pattern: /^stock-adjustment-requests\/\d+$/ },
  { method: "POST", pattern: /^stock-adjustment-requests\/\d+\/approve$/ },
  { method: "POST", pattern: /^stock-adjustment-requests\/\d+\/reject$/ },
  { method: "POST", pattern: /^stock-adjustment-requests\/\d+\/cancel$/ },
  { method: "GET", pattern: /^warehouses$/ },

  // Phase 14C — Inventory Ledger. Only the bounded, paginated collection;
  // the unbounded /inventory-movements/product/{id} and /reference/... bare
  // arrays are deliberately NOT exposed to the browser.
  { method: "GET", pattern: /^inventory-movements$/ },
  { method: "GET", pattern: /^inventory-movements\/daily$/ },

  // Phase 3 — Sales Orders. Backend enforces role (create/confirm = admin,
  // list/detail/cancel = warehouse+); the BFF only scopes which routes exist.
  { method: "GET", pattern: /^sales-orders$/ },
  { method: "GET", pattern: /^sales-orders\/\d+$/ },
  { method: "POST", pattern: /^sales-orders$/ },
  { method: "POST", pattern: /^sales-orders\/\d+\/confirm$/ },
  { method: "PUT", pattern: /^sales-orders\/\d+\/cancel$/ },
  // C1: change where an order ships, until it ships (admin; the API decides).
  { method: "PUT", pattern: /^sales-orders\/\d+\/ship-to$/ },
  // a draft written again, PO number + promised date + notes (admin), courier + tracking (warehouse too)
  { method: "PUT", pattern: /^sales-orders\/\d+(\/(details|delivery))?$/ },
  { method: "GET", pattern: /^sales-orders\/availability$/ },
  // the "paid" mark, nothing in the books (admin)
  { method: "PUT", pattern: /^sales-orders\/\d+\/paid$/ },
  { method: "DELETE", pattern: /^sales-orders\/\d+\/paid$/ },
  // what a customer is told about the order in LINE (sending: admin, backend enforced)
  { method: "GET", pattern: /^sales-orders\/\d+\/line$/ },
  { method: "POST", pattern: /^sales-orders\/\d+\/line\/(total|shipped)$/ },
  { method: "GET", pattern: /^customers$/ },

  // Phase 4 — Picking / Packing / Scanner (all warehouse+admin on the backend).
  { method: "POST", pattern: /^sales-orders\/\d+\/start-picking$/ },
  { method: "POST", pattern: /^sales-orders\/\d+\/scan-pick$/ },
  { method: "POST", pattern: /^sales-orders\/\d+\/complete-picking$/ },
  { method: "POST", pattern: /^sales-orders\/\d+\/scan-pack$/ },
  { method: "POST", pattern: /^sales-orders\/\d+\/complete-packing$/ },
  // Phase 12C.5 — Pick/Pack Undo (warehouse+admin; counter-only, no stock move).
  { method: "POST", pattern: /^sales-orders\/\d+\/undo-pick$/ },
  { method: "POST", pattern: /^sales-orders\/\d+\/undo-pack$/ },
  // one worker per order: release = warehouse+ (own order), takeover = admin (backend-enforced)
  { method: "POST", pattern: /^sales-orders\/\d+\/fulfillment\/(release|takeover)$/ },
  { method: "GET", pattern: /^sales-orders\/\d+\/packing-slip-data$/ },
  { method: "GET", pattern: /^sales-orders\/\d+\/shipping-label-data$/ },
  { method: "GET", pattern: /^sales-orders\/\d+\/(packing-slip|shipping-label)\/pdf$/ },
  { method: "GET", pattern: /^scan\/resolve$/ },

  // Phase 9 — Shipping / Complete / Return / Invoice / Audit. Backend enforces
  // role (ship/return = warehouse+admin, complete = admin, audit = admin).
  { method: "POST", pattern: /^sales-orders\/\d+\/ship$/ },
  // small orders: confirm, pick, pack and ship at once (admin; the API decides)
  { method: "POST", pattern: /^sales-orders\/\d+\/ship-in-one-step$/ },
  { method: "POST", pattern: /^sales-orders\/\d+\/complete$/ },
  { method: "POST", pattern: /^sales-orders\/\d+\/return$/ },
  { method: "GET", pattern: /^audit-logs$/ },
  { method: "GET", pattern: /^audit-logs\/\d+$/ },

  // the history of a document, those it belongs with, and notes for the team (backend: finance = admin)
  { method: "GET", pattern: /^documents\/(SALES_ORDER|PURCHASE_ORDER|QUOTATION|INVOICE|ADJUSTMENT_NOTE|BILLING_NOTE|PAYMENT_RECEIPT)\/\d+\/trail$/ },
  { method: "POST", pattern: /^documents\/(SALES_ORDER|PURCHASE_ORDER|QUOTATION|INVOICE|ADJUSTMENT_NOTE|BILLING_NOTE|PAYMENT_RECEIPT)\/\d+\/notes$/ },

  // Phase 5 — Purchase Orders + Receiving. Backend enforces role
  // (create/confirm/cancel = admin, list/detail/receive = warehouse+).
  { method: "GET", pattern: /^purchase-orders$/ },
  { method: "GET", pattern: /^purchase-orders\/\d+$/ },
  { method: "POST", pattern: /^purchase-orders$/ },
  { method: "POST", pattern: /^purchase-orders\/\d+\/confirm$/ },
  { method: "POST", pattern: /^purchase-orders\/\d+\/cancel$/ },
  { method: "POST", pattern: /^purchase-orders\/\d+\/receive$/ },
  // UI pack 3c — purchase order PDF (drafts preview with a DRAFT mark; seller and supplier frozen at confirm).
  { method: "GET", pattern: /^purchase-orders\/\d+\/pdf$/ },
  { method: "GET", pattern: /^suppliers$/ },

  // Phase 6 — Inventory Transfers + In-Transit (all warehouse+admin).
  { method: "GET", pattern: /^inventory-transfers$/ },
  { method: "GET", pattern: /^inventory-transfers\/\d+$/ },
  { method: "POST", pattern: /^inventory-transfers$/ },
  { method: "POST", pattern: /^inventory-transfers\/\d+\/dispatch$/ },
  { method: "POST", pattern: /^inventory-transfers\/\d+\/receive$/ },
  { method: "POST", pattern: /^inventory-transfers\/\d+\/cancel$/ },

  // Phase 7 — Product & Master-Data CRUD. Backend enforces role
  // (list/detail = warehouse+; create/update/delete = admin).
  { method: "GET", pattern: /^products\/search$/ },
  { method: "GET", pattern: /^products\/inactive$/ },
  { method: "POST", pattern: /^products$/ },
  { method: "PUT", pattern: /^products\/\d+$/ },
  { method: "DELETE", pattern: /^products\/\d+$/ },
  { method: "PUT", pattern: /^products\/\d+\/restore$/ },
  { method: "PUT", pattern: /^products\/\d+\/units$/ },
  { method: "POST", pattern: /^products\/\d+\/upload-image$/ },

  { method: "GET", pattern: /^categories$/ },
  { method: "GET", pattern: /^categories\/\d+$/ },
  { method: "POST", pattern: /^categories$/ },
  { method: "PUT", pattern: /^categories\/\d+$/ },
  { method: "DELETE", pattern: /^categories\/\d+$/ },
  // Warehouses and their locations (the list is the read-only directory above)
  { method: "POST", pattern: /^warehouses$/ },
  { method: "PUT", pattern: /^warehouses\/\d+$/ },
  { method: "POST", pattern: /^warehouses\/\d+\/locations$/ },
  { method: "PUT", pattern: /^warehouses\/\d+\/locations\/\d+$/ },
  // Units and brands
  { method: "GET", pattern: /^(units|brands)$/ },
  { method: "POST", pattern: /^(units|brands)$/ },
  { method: "PUT", pattern: /^(units|brands)\/\d+$/ },
  { method: "DELETE", pattern: /^(units|brands)\/\d+$/ },

  { method: "GET", pattern: /^customers\/\d+$/ },
  { method: "POST", pattern: /^customers$/ },
  { method: "PUT", pattern: /^customers\/\d+$/ },
  { method: "DELETE", pattern: /^customers\/\d+$/ },

  // Go-live G2 — user management (require_admin for every method, reads included).
  // Changing your own password goes through /api/auth/change-password instead,
  // because it replaces the session cookie.
  { method: "GET", pattern: /^users$/ },
  { method: "POST", pattern: /^users$/ },
  { method: "PATCH", pattern: /^users\/\d+$/ },
  { method: "POST", pattern: /^users\/\d+\/reset-password$/ },

  // Employees and pay runs: the backend wants an admin who may see pay (only `access` is open to any admin).
  { method: "GET", pattern: /^payroll\/access$/ },
  { method: "POST", pattern: /^payroll\/access\/claim$/ },
  { method: "GET", pattern: /^payroll\/employees(\/\d+)?$/ },
  { method: "POST", pattern: /^payroll\/employees$/ },
  { method: "PUT", pattern: /^payroll\/employees\/\d+$/ },
  { method: "DELETE", pattern: /^payroll\/employees\/\d+$/ },
  { method: "POST", pattern: /^payroll\/employees\/\d+\/rates$/ },
  { method: "DELETE", pattern: /^payroll\/employees\/\d+\/rates\/\d+$/ },
  { method: "GET", pattern: /^payroll\/candidates$/ },
  { method: "GET", pattern: /^payroll\/rules$/ },
  { method: "POST", pattern: /^payroll\/rules(\/\d+\/check)?$/ },
  { method: "DELETE", pattern: /^payroll\/rules\/\d+$/ },
  { method: "GET", pattern: /^payroll\/filings(\/(PND1|SSO|PND1A)\/\d{4}-\d{2}-\d{2}\/file)?$/ },
  { method: "POST", pattern: /^payroll\/filings$/ },
  { method: "DELETE", pattern: /^payroll\/filings\/\d+$/ },
  { method: "GET", pattern: /^payroll\/certificates\/\d{4}\/\d+$/ },
  { method: "GET", pattern: /^payroll\/runs(\/\d+)?$/ },
  { method: "POST", pattern: /^payroll\/runs$/ },
  { method: "PUT", pattern: /^payroll\/runs\/\d+$/ },
  { method: "DELETE", pattern: /^payroll\/runs\/\d+$/ },
  { method: "POST", pattern: /^payroll\/runs\/\d+\/(confirm|reopen|pay|void)$/ },
  { method: "GET", pattern: /^payroll\/runs\/\d+\/items\/\d+\/slip$/ },

  // F0b — seller company profile (GET: signed-in; PUT: require_admin).
  { method: "GET", pattern: /^company-profile$/ },
  { method: "PUT", pattern: /^company-profile$/ },
  // UI pack 3b — company logo: GET = signed-in (PNG bytes), PUT (multipart) / DELETE = require_admin.
  // I3: a 1-baht QR for the saved PromptPay id (admin), to scan and check whose account it is
  { method: "GET", pattern: /^company-profile\/promptpay-check$/ },
  { method: "GET", pattern: /^company-profile\/logo$/ },
  { method: "PUT", pattern: /^company-profile\/logo$/ },
  { method: "DELETE", pattern: /^company-profile\/logo$/ },

  // F1b — quotations (require_admin for every method, reads included).
  { method: "GET", pattern: /^quotations$/ },
  { method: "POST", pattern: /^quotations$/ },
  { method: "GET", pattern: /^quotations\/\d+$/ },
  { method: "PUT", pattern: /^quotations\/\d+$/ },
  { method: "DELETE", pattern: /^quotations\/\d+$/ },
  { method: "POST", pattern: /^quotations\/\d+\/(issue|accept|reject|void|revise|convert)$/ },
  // Binary PDF (rendered on the fly, never cached).
  { method: "GET", pattern: /^quotations\/\d+\/pdf$/ },

  // F2b — invoices and adjustment notes (require_admin for every method, reads included).
  { method: "GET", pattern: /^invoices$/ },
  { method: "POST", pattern: /^invoices$/ },
  { method: "GET", pattern: /^invoices\/revenue-summary$/ },
  { method: "GET", pattern: /^invoices\/\d+$/ },
  { method: "PUT", pattern: /^invoices\/\d+$/ },
  { method: "DELETE", pattern: /^invoices\/\d+$/ },
  { method: "POST", pattern: /^invoices\/\d+\/(issue|void)$/ },
  { method: "GET", pattern: /^invoices\/\d+\/pdf$/ },
  { method: "GET", pattern: /^adjustment-notes$/ },
  { method: "POST", pattern: /^adjustment-notes$/ },
  { method: "GET", pattern: /^adjustment-notes\/\d+$/ },
  { method: "PUT", pattern: /^adjustment-notes\/\d+$/ },
  { method: "DELETE", pattern: /^adjustment-notes\/\d+$/ },
  { method: "POST", pattern: /^adjustment-notes\/\d+\/(issue|void)$/ },
  { method: "GET", pattern: /^adjustment-notes\/\d+\/pdf$/ },
  // F3b — receipts, billing notes and AR aging (require_admin for every method, reads included).
  { method: "GET", pattern: /^invoices\/ar-aging$/ },
  { method: "GET", pattern: /^invoices\/ar-aging\/export$/ },
  { method: "GET", pattern: /^invoices\/gross-profit$/ },
  { method: "GET", pattern: /^invoices\/gross-profit\/export$/ },
  // F5 — accounting pack (require_admin).
  { method: "GET", pattern: /^accounting-pack(\/export)?$/ },
  // Excel import (require_admin): template download, check-only preview, all-or-nothing
  // commit (multipart; commit needs an Idempotency-Key, forwarded below).
  { method: "GET", pattern: /^imports\/(products|customers|suppliers|opening_stock)\/template$/ },
  { method: "POST", pattern: /^imports\/(products|customers|suppliers|opening_stock)\/(preview|commit)$/ },
  // F4b — supplier bills, payment vouchers and AP aging (require_admin for every method, reads included).
  { method: "GET", pattern: /^supplier-bills$/ },
  { method: "POST", pattern: /^supplier-bills$/ },
  { method: "GET", pattern: /^supplier-bills\/(ap-aging|ap-aging\/export|po-lines|billable-pos|expense-accounts)$/ },
  { method: "GET", pattern: /^supplier-bills\/\d+$/ },
  { method: "PUT", pattern: /^supplier-bills\/\d+$/ },
  { method: "DELETE", pattern: /^supplier-bills\/\d+$/ },
  { method: "POST", pattern: /^supplier-bills\/\d+\/(issue|void)$/ },
  { method: "GET", pattern: /^payment-vouchers$/ },
  { method: "POST", pattern: /^payment-vouchers$/ },
  { method: "GET", pattern: /^payment-vouchers\/\d+$/ },
  { method: "POST", pattern: /^payment-vouchers\/\d+\/void$/ },
  { method: "GET", pattern: /^payment-vouchers\/\d+\/pdf$/ },
  { method: "GET", pattern: /^payment-receipts$/ },
  { method: "POST", pattern: /^payment-receipts$/ },
  { method: "GET", pattern: /^payment-receipts\/\d+$/ },
  { method: "POST", pattern: /^payment-receipts\/\d+\/void$/ },
  { method: "GET", pattern: /^payment-receipts\/\d+\/pdf$/ },
  { method: "GET", pattern: /^billing-notes$/ },
  { method: "POST", pattern: /^billing-notes$/ },
  { method: "GET", pattern: /^billing-notes\/\d+$/ },
  { method: "PUT", pattern: /^billing-notes\/\d+$/ },
  { method: "DELETE", pattern: /^billing-notes\/\d+$/ },
  { method: "POST", pattern: /^billing-notes\/\d+\/(issue|void)$/ },
  { method: "GET", pattern: /^billing-notes\/\d+\/pdf$/ },

  { method: "GET", pattern: /^suppliers\/\d+$/ },
  { method: "POST", pattern: /^suppliers$/ },
  { method: "PUT", pattern: /^suppliers\/\d+$/ },
  { method: "DELETE", pattern: /^suppliers\/\d+$/ },

  { method: "GET", pattern: /^batches$/ },
  { method: "GET", pattern: /^batches\/expiring$/ },

  // Binary FileResponse — barcode / QR PNG and the product label PDF.
  { method: "GET", pattern: /^codes\/products\/\d+\/barcode$/ },
  { method: "GET", pattern: /^codes\/products\/\d+\/qrcode$/ },
  { method: "GET", pattern: /^labels\/product\/\d+$/ },

  // Product images are served by FastAPI's StaticFiles mount at the server
  // root (outside /api/v1) — passthrough so the browser never talks to
  // FastAPI directly and no API origin is hard-coded in client code.
  { method: "GET", pattern: /^uploads\/products\/[A-Za-z0-9._-]+$/ },

  // Phase 8 — Reports (all GET, require_warehouse = both roles).
  { method: "GET", pattern: /^reports\/operational-stock$/ },
  { method: "GET", pattern: /^reports\/expired-stock$/ },
  { method: "GET", pattern: /^reports\/near-expiry-stock$/ },
  { method: "GET", pattern: /^reports\/in-transit-stock$/ },
  { method: "GET", pattern: /^reports\/low-stock-operational$/ },
  { method: "GET", pattern: /^reports\/stock-movement$/ },
  { method: "GET", pattern: /^reports\/sales$/ },
  { method: "GET", pattern: /^reports\/sales-summary$/ },
  { method: "GET", pattern: /^reports\/purchase-orders$/ },
  { method: "GET", pattern: /^reports\/transfers$/ },
  { method: "GET", pattern: /^reports\/chart\/sales$/ },
  { method: "GET", pattern: /^reports\/chart\/stock$/ },
  { method: "GET", pattern: /^reports\/chart\/expiry$/ },
  // GL0-GL2: chart of accounts, fiscal years, posting, the journal, opening balances and closing (all require_admin on the backend).
  { method: "GET", pattern: /^gl\/accounts$/ },
  { method: "POST", pattern: /^gl\/accounts$/ },
  { method: "POST", pattern: /^gl\/accounts\/template$/ },
  { method: "PUT", pattern: /^gl\/accounts\/\d+$/ },
  { method: "DELETE", pattern: /^gl\/accounts\/\d+$/ },
  { method: "GET", pattern: /^gl\/fiscal-years$/ },
  { method: "POST", pattern: /^gl\/fiscal-years$/ },
  { method: "DELETE", pattern: /^gl\/fiscal-years\/\d+$/ },
  { method: "GET", pattern: /^gl\/posting-setup$/ },
  { method: "PUT", pattern: /^gl\/posting-setup\/settings$/ },
  { method: "POST", pattern: /^gl\/posting-setup\/default-rules$/ },
  { method: "PUT", pattern: /^gl\/posting-setup\/rules\/[A-Z_]+$/ },
  { method: "GET", pattern: /^gl\/postings$/ },
  { method: "GET", pattern: /^gl\/postings\/status$/ },
  { method: "POST", pattern: /^gl\/postings\/run$/ },
  { method: "GET", pattern: /^gl\/documents\/[A-Z_]+\/\d+$/ },
  { method: "GET", pattern: /^gl\/journal-entries$/ },
  { method: "GET", pattern: /^gl\/journal-entries\/\d+$/ },
  { method: "POST", pattern: /^gl\/journal-entries$/ },
  { method: "POST", pattern: /^gl\/journal-entries\/\d+\/reverse$/ },
  // everyday entries: "pay rent" and its account
  { method: "GET", pattern: /^gl\/quick-entries$/ },
  { method: "POST", pattern: /^gl\/quick-entries(\/suggested)?$/ },
  { method: "PUT", pattern: /^gl\/quick-entries\/\d+$/ },
  { method: "DELETE", pattern: /^gl\/quick-entries\/\d+$/ },
  { method: "GET", pattern: /^gl\/opening-balances$/ },
  { method: "PUT", pattern: /^gl\/opening-balances$/ },
  { method: "DELETE", pattern: /^gl\/opening-balances\/\d+$/ },
  { method: "GET", pattern: /^gl\/opening-balances\/suggestion$/ },
  { method: "GET", pattern: /^gl\/periods\/\d+\/close-check$/ },
  { method: "POST", pattern: /^gl\/periods\/\d+\/close$/ },
  { method: "POST", pattern: /^gl\/periods\/\d+\/reopen$/ },
  { method: "POST", pattern: /^gl\/postings\/\d+\/move$/ },
  // GL3: reports; "export" is the workbook
  { method: "GET", pattern: /^gl\/reports\/(trial-balance|profit-and-loss|balance-sheet|ledger|vat|withholding-tax|export)$/ },
  // I6: bank statements and matching (Admin only)
  { method: "GET", pattern: /^bank\/accounts$/ },
  { method: "POST", pattern: /^bank\/accounts$/ },
  { method: "PUT", pattern: /^bank\/accounts\/\d+$/ },
  { method: "GET", pattern: /^bank\/accounts\/\d+\/statements$/ },
  { method: "POST", pattern: /^bank\/accounts\/\d+\/statements(\/preview)?$/ },
  { method: "POST", pattern: /^bank\/accounts\/\d+\/auto-match$/ },
  { method: "DELETE", pattern: /^bank\/statements\/\d+$/ },
  { method: "GET", pattern: /^bank\/transactions(\/\d+)?$/ },
  { method: "POST", pattern: /^bank\/transactions\/\d+\/(match|ignore|reopen)$/ },
  // GL4: files kept with a document. Who may see them is decided per document; removing one is Admin only.
  { method: "GET", pattern: /^attachments$/ },
  { method: "POST", pattern: /^attachments(\/slip)?$/ },
  { method: "GET", pattern: /^attachments\/\d+\/file$/ },
  { method: "DELETE", pattern: /^attachments\/\d+$/ },
  // I0: webhooks and the outbound message log (all require_admin on the backend).
  { method: "GET", pattern: /^integrations\/status$/ },
  { method: "GET", pattern: /^integrations\/webhooks$/ },
  { method: "POST", pattern: /^integrations\/webhooks$/ },
  { method: "PATCH", pattern: /^integrations\/webhooks\/\d+$/ },
  { method: "DELETE", pattern: /^integrations\/webhooks\/\d+$/ },
  { method: "POST", pattern: /^integrations\/webhooks\/\d+\/rotate-secret$/ },
  { method: "POST", pattern: /^integrations\/webhooks\/\d+\/test$/ },
  { method: "GET", pattern: /^integrations\/outbox$/ },
  { method: "POST", pattern: /^integrations\/outbox\/\d+\/retry$/ },
  // Keys for programs to hand in chat orders with, and the orders that came in. Handing one in
  // is NOT here: it has its own route (/api/public/chat-orders), with a key instead of a session.
  { method: "GET", pattern: /^integrations\/api-keys$/ },
  { method: "POST", pattern: /^integrations\/api-keys$/ },
  { method: "DELETE", pattern: /^integrations\/api-keys\/\d+$/ },
  { method: "GET", pattern: /^chat-orders(\/\d+)?$/ },
  { method: "GET", pattern: /^chat-orders\/\d+\/line$/ },
  { method: "POST", pattern: /^chat-orders\/\d+\/(sales-order|dismiss|reopen|line-short)$/ },
  // Slips customers sent. Sending one is NOT here: it has its own route (/api/public/shop/pay), without a session.
  { method: "GET", pattern: /^payment-notices(\/\d+(\/slip)?)?$/ },
  { method: "POST", pattern: /^payment-notices\/\d+\/(paid|receipt|refuse)$/ },
  // Selling at the counter: all a cashier can call, next to /auth. Admins sell here too.
  { method: "GET", pattern: /^counter-sales\/(start|products|basket|customers|payment-qr|recent|sale)$/ },
  { method: "POST", pattern: /^counter-sales(\/approvals|\/\d+\/refunds)?$/ },
  { method: "GET", pattern: /^counter-sales\/(\d+\/receipt|refunds\/\d+\/slip)$/ },
  { method: "POST", pattern: /^counter-shifts(\/mine\/cash|\/\d+\/close)?$/ },
  // the product buttons and the discount limit of the counter page, everybody's shifts: admin (backend-enforced)
  { method: "PUT", pattern: /^counter-sales\/(quick|settings)$/ },
  { method: "GET", pattern: /^counter-shifts(\/\d+)?$/ },
  // I1: email a document (PDF attached), its history, a test email
  { method: "GET", pattern: /^integrations\/email\/defaults$/ },
  { method: "GET", pattern: /^integrations\/email\/messages$/ },
  { method: "POST", pattern: /^integrations\/email\/send$/ },
  { method: "POST", pattern: /^integrations\/email\/test$/ },
  // I2 — LINE OA: a customer's link (code, unlink), send a customer document
  // as a link, the document's links (cancel one). Admin only (backend-enforced).
  // The webhooks and document links are NOT here: they have their own routes
  // (/api/line/webhook, /api/messenger/webhook, /d/{token}) because they work without a session.
  { method: "GET", pattern: /^integrations\/line\/customers\/\d+$/ },
  { method: "POST", pattern: /^integrations\/line\/customers\/\d+\/link-code$/ },
  { method: "DELETE", pattern: /^integrations\/line\/customers\/\d+\/link$/ },
  { method: "DELETE", pattern: /^integrations\/messenger\/customers\/\d+\/link$/ },
  { method: "GET", pattern: /^integrations\/line\/defaults$/ },
  { method: "GET", pattern: /^integrations\/line\/messages$/ },
  { method: "POST", pattern: /^integrations\/line\/send$/ },
  { method: "GET", pattern: /^integrations\/line\/document-links$/ },
  { method: "POST", pattern: /^integrations\/line\/document-links\/\d+\/revoke$/ },

  // Binary XLSX FileResponse exports.
  { method: "GET", pattern: /^reports\/export\/stock$/ },
  { method: "GET", pattern: /^reports\/export\/sales$/ },
  { method: "GET", pattern: /^reports\/export\/low-stock$/ },
  { method: "GET", pattern: /^reports\/export\/expiring$/ },
];

/** Request headers the BFF forwards upstream verbatim (allow-list). */
const FORWARD_HEADERS = ["idempotency-key"];

/** Exported for allow-list unit tests (route.test.ts) — not used elsewhere. */
export function isAllowed(method: string, path: string): boolean {
  return ALLOW.some((r) => r.method === method && r.pattern.test(path));
}

async function forward(req: Request, ctx: RouteContext<"/api/bff/[...path]">) {
  const { path: segments } = await ctx.params;
  const path = (segments ?? []).join("/");
  const method = req.method.toUpperCase();

  if (!isAllowed(method, path)) {
    return NextResponse.json(
      { success: false, message: `Route not permitted through the BFF: ${method} /${path}` },
      { status: 404 },
    );
  }

  // Static product images live at the FastAPI server root, not under /api/v1.
  if (path.startsWith("uploads/")) {
    const token = await getSessionToken();
    try {
      const upstream = await fetch(`${serverConfig.apiBaseUrl}/${path}`, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
        cache: "no-store",
        signal: withUpstreamTimeout(),
      });
      const buf = await upstream.arrayBuffer();
      return new NextResponse(buf, {
        status: upstream.status,
        headers: { "content-type": upstream.headers.get("content-type") ?? "application/octet-stream" },
      });
    } catch (e) {
      return upstreamFailure(e);
    }
  }

  const query = Object.fromEntries(new URL(req.url).searchParams.entries());

  const reqContentType = req.headers.get("content-type") ?? "";
  const isMultipart = reqContentType.toLowerCase().startsWith("multipart/form-data");

  let json: unknown;
  let rawBody: ArrayBuffer | undefined;
  if (isMultipart) {
    // Pass the multipart payload (image upload) straight through — parsing it
    // as JSON would corrupt the boundary framing. The original content-type
    // header carries the boundary and must be preserved verbatim.
    rawBody = await req.arrayBuffer();
  } else if (method !== "GET" && method !== "DELETE") {
    try {
      json = await req.json();
    } catch {
      json = undefined;
    }
  }

  const forwarded: Record<string, string> = {};
  for (const h of FORWARD_HEADERS) {
    const v = req.headers.get(h);
    if (v) forwarded[h] = v;
  }

  try {
    const upstream = await rawRequest(`/${path}`, {
      method: method as "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
      query,
      json: rawBody ? undefined : json,
      body: rawBody,
      contentType: rawBody ? reqContentType : undefined,
      headers: forwarded,
    });

    const upstreamContentType = upstream.headers.get("content-type") ?? "application/json";
    const isJsonish = /^(application\/json|text\/)/i.test(upstreamContentType);
    const rid = upstream.headers.get("x-request-id");

    if (!isJsonish) {
      // Binary FileResponse (barcode / QR PNG, label PDF). Stream the bytes
      // unchanged; keep the disposition so a browser tab names the download.
      const buf = await upstream.arrayBuffer();
      const res = new NextResponse(buf, {
        status: upstream.status,
        headers: { "content-type": upstreamContentType },
      });
      const disposition = upstream.headers.get("content-disposition");
      if (disposition) res.headers.set("content-disposition", disposition);
      if (rid) res.headers.set("x-request-id", rid);
      return res;
    }

    const bodyText = await upstream.text();
    const res = new NextResponse(bodyText, {
      status: upstream.status,
      headers: { "content-type": upstreamContentType },
    });
    // a text file for the Revenue Department: its name is part of the format
    const named = upstream.headers.get("content-disposition");
    if (named) res.headers.set("content-disposition", named);
    if (rid) res.headers.set("x-request-id", rid);
    return res;
  } catch (e) {
    return upstreamFailure(e);
  }
}

/**
 * JSON error for a FastAPI call that failed in transport. A timeout (also one
 * that hits while the body streams) is 504 and carries no request id, so the
 * client treats the outcome as unknown, never as "nothing happened".
 */
function upstreamFailure(e: unknown): NextResponse {
  if (e instanceof ApiError) {
    return NextResponse.json(
      { success: false, message: e.userMessage, request_id: e.requestId },
      { status: e.status && e.status >= 400 ? e.status : 502 },
    );
  }
  if (isTimeout(e)) return NextResponse.json({ success: false, message: TIMEOUT_MESSAGE }, { status: 504 });
  return NextResponse.json({ success: false, message: "Upstream request failed." }, { status: 502 });
}

/**
 * Phase 14C (D9): BFF responses are per-user (role- and ownership-scoped,
 * e.g. redacted adjustment notes), so neither the browser nor any proxy may
 * store one and replay it to someone else. Product images (`uploads/…`)
 * are identical for every user and stay cacheable. Exported for tests.
 */
export function applyCachePolicy(path: string, res: Response): Response {
  if (!path.startsWith("uploads/")) res.headers.set("cache-control", "private, no-store");
  return res;
}

async function proxy(req: Request, ctx: RouteContext<"/api/bff/[...path]">) {
  const { path: segments } = await ctx.params;
  return applyCachePolicy((segments ?? []).join("/"), await forward(req, ctx));
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE };
