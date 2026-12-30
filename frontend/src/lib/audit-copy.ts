import type { MessageKey, MessageVars } from "@/lib/i18n/translate";
import { auditActionLabel, auditEntityLabel } from "@/lib/api/schemas/audit";

/**
 * P6 — display-time translation of the audit log's action and entity codes.
 * auditActionLabel / auditEntityLabel in lib/api/schemas/audit.ts stay as
 * they are; audit-copy.test.ts proves the English dictionary text equals what
 * they return. Codes the backend adds later fall back to those helpers.
 */

type T = (key: MessageKey, vars?: MessageVars) => string;

/** Action codes the backend writes to audit_logs.action. */
export const AUDIT_ACTION_KEY: Record<string, MessageKey> = {
  STOCK_IN: "auditCopy.act_STOCK_IN",
  BATCH_IN: "auditCopy.act_BATCH_IN",
  STOCK_OUT_FIFO: "auditCopy.act_STOCK_OUT_FIFO",
  STOCK_OUT_FEFO: "auditCopy.act_STOCK_OUT_FEFO",
  STOCK_ADJUST: "auditCopy.act_STOCK_ADJUST",
  CREATE_ADJUSTMENT_REQUEST: "auditCopy.act_CREATE_ADJUSTMENT_REQUEST",
  APPROVE_ADJUSTMENT_REQUEST: "auditCopy.act_APPROVE_ADJUSTMENT_REQUEST",
  REJECT_ADJUSTMENT_REQUEST: "auditCopy.act_REJECT_ADJUSTMENT_REQUEST",
  CANCEL_ADJUSTMENT_REQUEST: "auditCopy.act_CANCEL_ADJUSTMENT_REQUEST",
  CREATE_SALES_ORDER: "auditCopy.act_CREATE_SALES_ORDER",
  UPDATE_SALES_ORDER: "auditCopy.act_UPDATE_SALES_ORDER",
  UPDATE_SHIP_TO: "auditCopy.act_UPDATE_SHIP_TO",
  UPDATE_ORDER_DETAILS: "auditCopy.act_UPDATE_ORDER_DETAILS",
  UPDATE_DELIVERY: "auditCopy.act_UPDATE_DELIVERY",
  MARK_ORDER_PAID: "auditCopy.act_MARK_ORDER_PAID",
  CLEAR_ORDER_PAID: "auditCopy.act_CLEAR_ORDER_PAID",
  CONFIRM_SALES_ORDER: "auditCopy.act_CONFIRM_SALES_ORDER",
  CANCEL_SALES_ORDER: "auditCopy.act_CANCEL_SALES_ORDER",
  START_PICKING: "auditCopy.act_START_PICKING",
  SCAN_PICK: "auditCopy.act_SCAN_PICK",
  COUNT_PICK: "auditCopy.act_COUNT_PICK",
  PICK_UNDO: "auditCopy.act_PICK_UNDO",
  COMPLETE_PICKING: "auditCopy.act_COMPLETE_PICKING",
  SCAN_PACK: "auditCopy.act_SCAN_PACK",
  COUNT_PACK: "auditCopy.act_COUNT_PACK",
  PACK_UNDO: "auditCopy.act_PACK_UNDO",
  COMPLETE_PACKING: "auditCopy.act_COMPLETE_PACKING",
  RELEASE_FULFILLMENT: "auditCopy.act_RELEASE_FULFILLMENT",
  TAKE_OVER_FULFILLMENT: "auditCopy.act_TAKE_OVER_FULFILLMENT",
  SHIP_SALES_ORDER: "auditCopy.act_SHIP_SALES_ORDER",
  SKIP_PICK_AND_PACK: "auditCopy.act_SKIP_PICK_AND_PACK",
  COMPLETE: "auditCopy.act_COMPLETE",
  SALES_RETURN: "auditCopy.act_SALES_RETURN",
  COUNTER_SALE: "auditCopy.act_COUNTER_SALE",
  COUNTER_REFUND: "auditCopy.act_COUNTER_REFUND",
  COUNTER_BUTTONS: "auditCopy.act_COUNTER_BUTTONS",
  COUNTER_SETTINGS: "auditCopy.act_COUNTER_SETTINGS",
  OPEN_COUNTER_SHIFT: "auditCopy.act_OPEN_COUNTER_SHIFT",
  MOVE_COUNTER_CASH: "auditCopy.act_MOVE_COUNTER_CASH",
  CLOSE_COUNTER_SHIFT: "auditCopy.act_CLOSE_COUNTER_SHIFT",
  CREATE_TRANSFER: "auditCopy.act_CREATE_TRANSFER",
  DISPATCH_TRANSFER: "auditCopy.act_DISPATCH_TRANSFER",
  RECEIVE_TRANSFER: "auditCopy.act_RECEIVE_TRANSFER",
  CANCEL_TRANSFER: "auditCopy.act_CANCEL_TRANSFER",
  CREATE_PURCHASE_ORDER: "auditCopy.act_CREATE_PURCHASE_ORDER",
  CONFIRM_PURCHASE_ORDER: "auditCopy.act_CONFIRM_PURCHASE_ORDER",
  RECEIVE_PURCHASE_ORDER: "auditCopy.act_RECEIVE_PURCHASE_ORDER",
  CANCEL_PURCHASE_ORDER: "auditCopy.act_CANCEL_PURCHASE_ORDER",
  CREATE_PRODUCT: "auditCopy.act_CREATE_PRODUCT",
  CREATE_CATEGORY: "auditCopy.act_CREATE_CATEGORY",
  CREATE_UNIT: "auditCopy.act_CREATE_UNIT",
  UPDATE_UNIT: "auditCopy.act_UPDATE_UNIT",
  DELETE_UNIT: "auditCopy.act_DELETE_UNIT",
  CREATE_BRAND: "auditCopy.act_CREATE_BRAND",
  UPDATE_BRAND: "auditCopy.act_UPDATE_BRAND",
  DELETE_BRAND: "auditCopy.act_DELETE_BRAND",
  CREATE_API_KEY: "auditCopy.act_CREATE_API_KEY",
  DELETE_API_KEY: "auditCopy.act_DELETE_API_KEY",
  DISMISS_CHAT_ORDER: "auditCopy.act_DISMISS_CHAT_ORDER",
  REOPEN_CHAT_ORDER: "auditCopy.act_REOPEN_CHAT_ORDER",
  CREATE_WAREHOUSE: "auditCopy.act_CREATE_WAREHOUSE",
  UPDATE_WAREHOUSE: "auditCopy.act_UPDATE_WAREHOUSE",
  CREATE_LOCATION: "auditCopy.act_CREATE_LOCATION",
  UPDATE_LOCATION: "auditCopy.act_UPDATE_LOCATION",
  DATA_IMPORT: "auditCopy.act_DATA_IMPORT",
  OPENING_STOCK: "auditCopy.act_OPENING_STOCK",
  UPDATE_PRODUCT: "auditCopy.act_UPDATE_PRODUCT",
  UPDATE_PRODUCT_UNITS: "auditCopy.act_UPDATE_PRODUCT_UNITS",
  SOFT_DELETE_PRODUCT: "auditCopy.act_SOFT_DELETE_PRODUCT",
  RESTORE_PRODUCT: "auditCopy.act_RESTORE_PRODUCT",
  UPLOAD_PRODUCT_IMAGE: "auditCopy.act_UPLOAD_PRODUCT_IMAGE",
  DERIVE_INVENTORY_TOTAL: "auditCopy.act_DERIVE_INVENTORY_TOTAL",
  CREATE_COMPANY_PROFILE: "auditCopy.act_CREATE_COMPANY_PROFILE",
  UPDATE_COMPANY_PROFILE: "auditCopy.act_UPDATE_COMPANY_PROFILE",
  CREATE_QUOTATION: "auditCopy.act_CREATE_QUOTATION",
  UPDATE_QUOTATION: "auditCopy.act_UPDATE_QUOTATION",
  DELETE_QUOTATION: "auditCopy.act_DELETE_QUOTATION",
  ISSUE_QUOTATION: "auditCopy.act_ISSUE_QUOTATION",
  ACCEPT_QUOTATION: "auditCopy.act_ACCEPT_QUOTATION",
  REJECT_QUOTATION: "auditCopy.act_REJECT_QUOTATION",
  VOID_QUOTATION: "auditCopy.act_VOID_QUOTATION",
  REVISE_QUOTATION: "auditCopy.act_REVISE_QUOTATION",
  CONVERT_QUOTATION: "auditCopy.act_CONVERT_QUOTATION",
  CREATE_INVOICE: "auditCopy.act_CREATE_INVOICE",
  UPDATE_INVOICE: "auditCopy.act_UPDATE_INVOICE",
  DELETE_INVOICE: "auditCopy.act_DELETE_INVOICE",
  ISSUE_INVOICE: "auditCopy.act_ISSUE_INVOICE",
  VOID_INVOICE: "auditCopy.act_VOID_INVOICE",
  CREATE_ADJUSTMENT_NOTE: "auditCopy.act_CREATE_ADJUSTMENT_NOTE",
  UPDATE_ADJUSTMENT_NOTE: "auditCopy.act_UPDATE_ADJUSTMENT_NOTE",
  DELETE_ADJUSTMENT_NOTE: "auditCopy.act_DELETE_ADJUSTMENT_NOTE",
  ISSUE_ADJUSTMENT_NOTE: "auditCopy.act_ISSUE_ADJUSTMENT_NOTE",
  VOID_ADJUSTMENT_NOTE: "auditCopy.act_VOID_ADJUSTMENT_NOTE",
  CREATE_BILLING_NOTE: "auditCopy.act_CREATE_BILLING_NOTE",
  UPDATE_BILLING_NOTE: "auditCopy.act_UPDATE_BILLING_NOTE",
  DELETE_BILLING_NOTE: "auditCopy.act_DELETE_BILLING_NOTE",
  ISSUE_BILLING_NOTE: "auditCopy.act_ISSUE_BILLING_NOTE",
  VOID_BILLING_NOTE: "auditCopy.act_VOID_BILLING_NOTE",
  CREATE_SUPPLIER_BILL: "auditCopy.act_CREATE_SUPPLIER_BILL",
  UPDATE_SUPPLIER_BILL: "auditCopy.act_UPDATE_SUPPLIER_BILL",
  DELETE_SUPPLIER_BILL: "auditCopy.act_DELETE_SUPPLIER_BILL",
  ISSUE_SUPPLIER_BILL: "auditCopy.act_ISSUE_SUPPLIER_BILL",
  VOID_SUPPLIER_BILL: "auditCopy.act_VOID_SUPPLIER_BILL",
  CREATE_RECEIPT: "auditCopy.act_CREATE_RECEIPT",
  VOID_RECEIPT: "auditCopy.act_VOID_RECEIPT",
  CREATE_PAYMENT_VOUCHER: "auditCopy.act_CREATE_PAYMENT_VOUCHER",
  VOID_PAYMENT_VOUCHER: "auditCopy.act_VOID_PAYMENT_VOUCHER",
  USER_CREATE: "auditCopy.act_USER_CREATE",
  USER_UPDATE: "auditCopy.act_USER_UPDATE",
  CREATE_CHART_OF_ACCOUNTS: "auditCopy.act_CREATE_CHART_OF_ACCOUNTS",
  CREATE_LEDGER_ACCOUNT: "auditCopy.act_CREATE_LEDGER_ACCOUNT",
  UPDATE_LEDGER_ACCOUNT: "auditCopy.act_UPDATE_LEDGER_ACCOUNT",
  DELETE_LEDGER_ACCOUNT: "auditCopy.act_DELETE_LEDGER_ACCOUNT",
  CREATE_FISCAL_YEAR: "auditCopy.act_CREATE_FISCAL_YEAR",
  DELETE_FISCAL_YEAR: "auditCopy.act_DELETE_FISCAL_YEAR",
  UPDATE_POSTING_RULE: "auditCopy.act_UPDATE_POSTING_RULE",
  UPDATE_POSTING_SETTINGS: "auditCopy.act_UPDATE_POSTING_SETTINGS",
  POST_WAITING_DOCUMENTS: "auditCopy.act_POST_WAITING_DOCUMENTS",
  POST_JOURNAL_ENTRY: "auditCopy.act_POST_JOURNAL_ENTRY",
  // not in the audit log: how the history of an entry says that a document posted it
  POSTED_FROM_DOCUMENT: "auditCopy.act_POSTED_FROM_DOCUMENT",
  REVERSE_JOURNAL_ENTRY: "auditCopy.act_REVERSE_JOURNAL_ENTRY",
  SAVE_OPENING_BALANCES: "auditCopy.act_SAVE_OPENING_BALANCES",
  REMOVE_OPENING_BALANCES: "auditCopy.act_REMOVE_OPENING_BALANCES",
  CLOSE_PERIOD: "auditCopy.act_CLOSE_PERIOD",
  REOPEN_PERIOD: "auditCopy.act_REOPEN_PERIOD",
  MOVE_DOCUMENT_POSTING: "auditCopy.act_MOVE_DOCUMENT_POSTING",
  ATTACH_FILE: "auditCopy.act_ATTACH_FILE",
  ADD_NOTE: "auditCopy.act_ADD_NOTE",
  REMOVE_FILE: "auditCopy.act_REMOVE_FILE",
  CREATE_BANK_ACCOUNT: "auditCopy.act_CREATE_BANK_ACCOUNT",
  UPDATE_BANK_ACCOUNT: "auditCopy.act_UPDATE_BANK_ACCOUNT",
  IMPORT_BANK_STATEMENT: "auditCopy.act_IMPORT_BANK_STATEMENT",
  REMOVE_BANK_STATEMENT: "auditCopy.act_REMOVE_BANK_STATEMENT",
  MATCH_BANK_TRANSACTION: "auditCopy.act_MATCH_BANK_TRANSACTION",
  REOPEN_BANK_TRANSACTION: "auditCopy.act_REOPEN_BANK_TRANSACTION",
  IGNORE_BANK_TRANSACTION: "auditCopy.act_IGNORE_BANK_TRANSACTION",
  USER_PASSWORD_RESET: "auditCopy.act_USER_PASSWORD_RESET",
  PASSWORD_CHANGE: "auditCopy.act_PASSWORD_CHANGE",
  PASSWORD_SET_ON_SERVER: "auditCopy.act_PASSWORD_SET_ON_SERVER",
  LOGIN_FAILED: "auditCopy.act_LOGIN_FAILED",
  LOGIN_LIMIT_REACHED: "auditCopy.act_LOGIN_LIMIT_REACHED",
};

/** Table names the backend writes to audit_logs.table_name. */
export const AUDIT_ENTITY_KEY: Record<string, MessageKey> = {
  sales_orders: "auditCopy.ent_sales_orders",
  purchase_orders: "auditCopy.ent_purchase_orders",
  inventory_transfers: "auditCopy.ent_inventory_transfers",
  products: "auditCopy.ent_products",
  categories: "auditCopy.ent_categories",
  units: "auditCopy.ent_units",
  brands: "auditCopy.ent_brands",
  api_keys: "auditCopy.ent_api_keys",
  chat_orders: "auditCopy.ent_chat_orders",
  warehouses: "auditCopy.ent_warehouses",
  warehouse_locations: "auditCopy.ent_warehouse_locations",
  customers: "auditCopy.ent_customers",
  suppliers: "auditCopy.ent_suppliers",
  stock_balances: "auditCopy.ent_stock_balances",
  product_batches: "auditCopy.ent_product_batches",
  users: "auditCopy.ent_users",
  stock_adjustment_requests: "auditCopy.ent_stock_adjustment_requests",
  stock_transactions: "auditCopy.ent_stock_transactions",
  inventory_movements: "auditCopy.ent_inventory_movements",
  inventory_transfer_items: "auditCopy.ent_inventory_transfer_items",
  company_profile: "auditCopy.ent_company_profile",
  quotations: "auditCopy.ent_quotations",
  invoices: "auditCopy.ent_invoices",
  adjustment_notes: "auditCopy.ent_adjustment_notes",
  billing_notes: "auditCopy.ent_billing_notes",
  payment_receipts: "auditCopy.ent_payment_receipts",
  payment_vouchers: "auditCopy.ent_payment_vouchers",
  supplier_bills: "auditCopy.ent_supplier_bills",
  gl_accounts: "auditCopy.ent_gl_accounts",
  fiscal_years: "auditCopy.ent_fiscal_years",
  gl_posting_rules: "auditCopy.ent_gl_posting_rules",
  gl_posting_settings: "auditCopy.ent_gl_posting_settings",
  gl_postings: "auditCopy.ent_gl_postings",
  journal_entries: "auditCopy.ent_journal_entries",
  accounting_periods: "auditCopy.ent_accounting_periods",
  bank_accounts: "auditCopy.ent_bank_accounts",
  bank_statements: "auditCopy.ent_bank_statements",
  bank_transactions: "auditCopy.ent_bank_transactions",
};

export function auditActionText(t: T, action: string | null): string {
  const key = action ? AUDIT_ACTION_KEY[action] : undefined;
  return key ? t(key) : auditActionLabel(action);
}

export function auditEntityText(t: T, table: string | null): string {
  const key = table ? AUDIT_ENTITY_KEY[table] : undefined;
  return key ? t(key) : auditEntityLabel(table);
}

/**
 * UI pack 3: the timeline's colour groups. Only for display; the action code
 * stays the record. Order matters: user-account actions first, then
 * reversals, then issued documents and money, everything else is "make".
 */
export type AuditKind = "make" | "issue" | "void" | "user";
export const AUDIT_KINDS: readonly AuditKind[] = ["make", "issue", "void", "user"];

export function auditKind(action: string | null): AuditKind {
  const a = action ?? "";
  if (/^(USER|PASSWORD|LOGIN)_/.test(a)) return "user";
  if (/^(VOID|DELETE|SOFT_DELETE|CANCEL|REJECT)_/.test(a) || a === "REMOVE_FILE" || a === "REMOVE_BANK_STATEMENT") return "void";
  if (/^ISSUE_/.test(a) || a === "CREATE_RECEIPT" || a === "CREATE_PAYMENT_VOUCHER") return "issue";
  return "make";
}

