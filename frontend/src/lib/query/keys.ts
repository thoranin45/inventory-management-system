import type { DocKind } from "@/lib/api/schemas/document-trail";

const TRAIL_UNDER: Record<DocKind, string> = {
  SALES_ORDER: "sales-orders",
  PURCHASE_ORDER: "purchase-orders",
  QUOTATION: "quotations",
  INVOICE: "invoices",
  ADJUSTMENT_NOTE: "adjustments",
  BILLING_NOTE: "billing",
  PAYMENT_RECEIPT: "receipts",
  SUPPLIER_BILL: "supplier-bills",
  PAYMENT_VOUCHER: "payment-vouchers",
  TRANSFER: "inventory-transfers",
  STOCK_ADJUSTMENT: "stock-adjustment-requests",
  JOURNAL_ENTRY: "gl",
};

/** Centralised, stable TanStack Query keys. */
export const queryKeys = {
  session: ["session"] as const,
  dashboardSummary: ["dashboard", "summary"] as const,
  attentionSummary: ["attention", "summary"] as const,
  attentionBell: ["attention", "bell"] as const,
  /** Dashboard Recent activity (newest ledger rows); stock-changing mutations invalidate this prefix. */
  recentActivity: ["dashboard", "recent-activity"] as const,
  search: (q: string) => ["search", q] as const,

  products: {
    all: ["products"] as const,
    list: (params: Record<string, unknown>) => ["products", "list", params] as const,
    detail: (id: number | string) => ["products", "detail", String(id)] as const,
  },
  stock: {
    all: ["stock-balances"] as const,
    list: (params: Record<string, unknown>) => ["stock-balances", "list", params] as const,
    byProduct: (id: number | string, params: Record<string, unknown>) =>
      ["stock-balances", "product", String(id), params] as const,
    inTransit: (params: Record<string, unknown>) => ["stock-balances", "in-transit", params] as const,
    sellable: (productIds: number[]) => ["stock-balances", "sellable", productIds] as const,
  },
  sales: {
    all: ["sales-orders"] as const,
    list: (params: Record<string, unknown>) => ["sales-orders", "list", params] as const,
    detail: (id: number | string) => ["sales-orders", "detail", String(id)] as const,
    line: (id: number) => ["sales-orders", "line", id] as const,
    packingSlip: (id: number | string) => ["sales-orders", "packing-slip", String(id)] as const,
    shippingLabel: (id: number | string) => ["sales-orders", "shipping-label", String(id)] as const,
  },
  scanResolve: (barcode: string, context: string) => ["scan", "resolve", context, barcode] as const,
  companyProfile: ["company-profile"] as const,
  promptPayCheck: (promptpayId: string) => ["company-profile", "promptpay-check", promptpayId] as const,
  quotations: {
    all: ["quotations"] as const,
    list: (params: Record<string, unknown>) => ["quotations", "list", params] as const,
    detail: (id: number | string) => ["quotations", "detail", String(id)] as const,
  },
  invoices: {
    all: ["invoices"] as const,
    list: (params: Record<string, unknown>) => ["invoices", "list", params] as const,
    detail: (id: number | string) => ["invoices", "detail", String(id)] as const,
    revenue: (year: number | string) => ["invoices", "revenue", String(year)] as const,
  },
  receipts: {
    all: ["receipts"] as const,
    list: (params: Record<string, unknown>) => ["receipts", "list", params] as const,
    detail: (id: number | string) => ["receipts", "detail", String(id)] as const,
  },
  billing: {
    all: ["billing"] as const,
    list: (params: Record<string, unknown>) => ["billing", "list", params] as const,
    detail: (id: number | string) => ["billing", "detail", String(id)] as const,
  },
  aging: {
    all: ["aging"] as const,
    report: (asOf: string) => ["aging", asOf] as const,
  },
  bills: {
    all: ["supplier-bills"] as const,
    list: (params: Record<string, unknown>) => ["supplier-bills", "list", params] as const,
    detail: (id: number | string) => ["supplier-bills", "detail", String(id)] as const,
    poLines: (poId: number | string, excludeBillId: number | string) =>
      ["supplier-bills", "po-lines", String(poId), String(excludeBillId)] as const,
    billablePos: (supplierId: number | string) => ["supplier-bills", "billable-pos", String(supplierId)] as const,
    expenseAccounts: (supplierId: number | string) => ["supplier-bills", "expense-accounts", String(supplierId)] as const,
  },
  vouchers: {
    all: ["payment-vouchers"] as const,
    list: (params: Record<string, unknown>) => ["payment-vouchers", "list", params] as const,
    detail: (id: number | string) => ["payment-vouchers", "detail", String(id)] as const,
  },
  apAging: {
    all: ["ap-aging"] as const,
    report: (asOf: string) => ["ap-aging", asOf] as const,
  },
  accountingPack: {
    all: ["accounting-pack"] as const,
    summary: (dateFrom: string, dateTo: string) => ["accounting-pack", dateFrom, dateTo] as const,
  },
  profit: {
    all: ["profit"] as const,
    report: (params: Record<string, unknown>) => ["profit", params] as const,
  },
  adjustments: {
    all: ["adjustments"] as const,
    list: (params: Record<string, unknown>) => ["adjustments", "list", params] as const,
    detail: (id: number | string) => ["adjustments", "detail", String(id)] as const,
  },
  customers: {
    all: ["customers"] as const,
    list: (params: Record<string, unknown>) => ["customers", "list", params] as const,
    detail: (id: number | string) => ["customers", "detail", String(id)] as const,
  },
  categories: {
    all: ["categories"] as const,
    list: (params: Record<string, unknown>) => ["categories", "list", params] as const,
    detail: (id: number | string) => ["categories", "detail", String(id)] as const,
  },
  units: {
    all: ["units"] as const,
    list: (params: Record<string, unknown>) => ["units", "list", params] as const,
  },
  brands: {
    all: ["brands"] as const,
    list: (params: Record<string, unknown>) => ["brands", "list", params] as const,
  },
  batches: {
    all: ["batches"] as const,
    list: (params: Record<string, unknown>) => ["batches", "list", params] as const,
  },
  reports: {
    all: ["reports"] as const,
    view: (name: string, params: Record<string, unknown>) => ["reports", name, params] as const,
  },
  audit: {
    all: ["audit-logs"] as const,
  },
  purchaseOrders: {
    all: ["purchase-orders"] as const,
    list: (params: Record<string, unknown>) => ["purchase-orders", "list", params] as const,
    detail: (id: number | string) => ["purchase-orders", "detail", String(id)] as const,
  },
  /** Under the documents' own prefix, so whatever refreshes them refreshes their history too. */
  documentTrail: (kind: DocKind, id: number) => [TRAIL_UNDER[kind], "trail", String(id)] as const,
  documentTrails: (kind: DocKind) => [TRAIL_UNDER[kind], "trail"] as const,
  suppliers: {
    all: ["suppliers"] as const,
    list: (params: Record<string, unknown>) => ["suppliers", "list", params] as const,
    detail: (id: number | string) => ["suppliers", "detail", String(id)] as const,
  },
  transfers: {
    all: ["inventory-transfers"] as const,
    list: (params: Record<string, unknown>) => ["inventory-transfers", "list", params] as const,
    detail: (id: number | string) => ["inventory-transfers", "detail", String(id)] as const,
  },
  stockAdjustmentRequests: {
    all: ["stock-adjustment-requests"] as const,
    list: (params: Record<string, unknown>) => ["stock-adjustment-requests", "list", params] as const,
    detail: (id: number | string) => ["stock-adjustment-requests", "detail", String(id)] as const,
  },
  warehouses: {
    all: ["warehouses"] as const,
  },
  /** Go-live G2: admin user management. */
  users: {
    all: ["users"] as const,
  },
  /** Employees and pay runs (admins who may see pay). */
  payroll: {
    all: ["payroll"] as const,
    access: ["payroll", "access"] as const,
    employees: ["payroll", "employees"] as const,
    employee: (id: number) => ["payroll", "employees", id] as const,
    runs: (query: Record<string, unknown>) => ["payroll", "runs", "list", query] as const,
    run: (id: number) => ["payroll", "runs", "detail", id] as const,
    candidates: (month: string) => ["payroll", "candidates", month] as const,
    rules: ["payroll", "rules"] as const,
    filings: (year: number) => ["payroll", "filings", year] as const,
  },
  /** GL0-GL2: chart of accounts, fiscal years, posting rules, the journal and opening balances (Admin only). */
  gl: {
    all: ["gl"] as const,
    accounts: ["gl", "accounts"] as const,
    quickEntries: ["gl", "quick-entries"] as const,
    fiscalYears: ["gl", "fiscal-years"] as const,
    postingSetup: ["gl", "posting-setup"] as const,
    postingStatus: ["gl", "posting-status"] as const,
    postings: (query: Record<string, unknown>) => ["gl", "postings", query] as const,
    journal: (query: Record<string, unknown>) => ["gl", "journal", query] as const,
    journalEntry: (id: number) => ["gl", "journal-entry", id] as const,
    document: (type: string, id: number, status: string) => ["gl", "document", type, id, status] as const,
    opening: ["gl", "opening-balances"] as const,
    closeCheck: (periodId: number) => ["gl", "close-check", periodId] as const,
    report: (name: string, query: Record<string, unknown>) => ["gl", "report", name, query] as const,
  },
  /** GL4: files kept with a document. The status is in the key: a void document takes no more files. */
  attachments: {
    all: ["attachments"] as const,
    list: (type: string, id: number, status: string) => ["attachments", type, id, status] as const,
  },
  /** I6: bank accounts, statements and transactions (Admin only). */
  bank: {
    all: ["bank"] as const,
    accounts: ["bank", "accounts"] as const,
    statements: (accountId: number) => ["bank", "statements", accountId] as const,
    transactions: (query: Record<string, unknown>) => ["bank", "transactions", query] as const,
    transaction: (id: number) => ["bank", "transaction", id] as const,
  },
  /** Orders customers wrote in a chat (Admin only). */
  chatOrders: {
    all: ["chat-orders"] as const,
    list: (params: Record<string, unknown>) => ["chat-orders", "list", params] as const,
    detail: (id: number) => ["chat-orders", "detail", id] as const,
    line: (id: number) => ["chat-orders", "line", id] as const,
  },
  /** Payments customers told the shop of, with a slip (Admin only). */
  paymentNotices: {
    all: ["payment-notices"] as const,
    list: (params: Record<string, unknown>) => ["payment-notices", "list", params] as const,
    detail: (id: number) => ["payment-notices", "detail", id] as const,
  },
  /** Selling at the counter. */
  counter: {
    start: ["counter", "start"] as const,
    recent: ["counter", "recent"] as const,
    products: (search: string) => ["counter", "products", search] as const,
    customers: (search: string) => ["counter", "customers", search] as const,
    qr: (amount: string) => ["counter", "qr", amount] as const,
    receipt: (saleId: number) => ["counter", "receipt", saleId] as const,
    refundable: (receipt: string) => ["counter", "refundable", receipt] as const,
  },
  /** The shifts of everybody at the counter (Admin only). */
  counterShifts: {
    all: ["counter-shifts"] as const,
    list: (query: Record<string, unknown>) => ["counter-shifts", "list", query] as const,
    detail: (id: number) => ["counter-shifts", "detail", id] as const,
  },
  /** I0: webhooks and the outbound message log (Admin only). */
  integrations: {
    all: ["integrations"] as const,
    status: ["integrations", "status"] as const,
    webhooks: ["integrations", "webhooks"] as const,
    apiKeys: ["integrations", "api-keys"] as const,
    outbox: (params: Record<string, unknown>) => ["integrations", "outbox", params] as const,
    emailDefaults: (kind: string, id: number) => ["integrations", "email", "defaults", kind, id] as const,
    documentEmails: (kind: string, id: number) => ["integrations", "email", "messages", kind, id] as const,
    lineDefaults: (kind: string, id: number) => ["integrations", "line", "defaults", kind, id] as const,
    lineMessages: (kind: string, id: number) => ["integrations", "line", "messages", kind, id] as const,
    documentLinks: (kind: string, id: number) => ["integrations", "line", "links", kind, id] as const,
    customerLine: (id: number) => ["integrations", "line", "customer", id] as const,
  },
  /** Phase 14C: the viewer id is part of the key — redaction is per user. */
  inventoryLedger: {
    all: ["inventory-movements"] as const,
    list: (viewerId: number | string, params: Record<string, unknown>) =>
      ["inventory-movements", "list", String(viewerId), params] as const,
  },
};
