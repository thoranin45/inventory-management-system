import { describe, expect, it } from "vitest";

import { AUDIT_ENTITY_LABEL, auditActionLabel, auditEntityLabel } from "@/lib/api/schemas/audit";
import { DICTIONARIES, translate, type MessageKey, type MessageVars } from "@/lib/i18n/translate";
import { AUDIT_ACTION_KEY, AUDIT_ENTITY_KEY, auditActionText, auditEntityText, auditKind } from "./audit-copy";

const en = (k: MessageKey, v?: MessageVars) => translate(DICTIONARIES.en, k, v);
const th = (k: MessageKey, v?: MessageVars) => translate(DICTIONARIES.th, k, v);

describe("audit-copy: English is unchanged, Thai is translated", () => {
  it("actions: English equals auditActionLabel, Thai differs", () => {
    for (const code of Object.keys(AUDIT_ACTION_KEY)) {
      expect(auditActionText(en, code), code).toBe(auditActionLabel(code));
      expect(auditActionText(th, code), code).not.toBe(auditActionLabel(code));
    }
  });

  it("entities: every AUDIT_ENTITY_LABEL entry is keyed; English equals auditEntityLabel", () => {
    for (const table of Object.keys(AUDIT_ENTITY_LABEL)) expect(AUDIT_ENTITY_KEY[table], table).toBeDefined();
    for (const table of Object.keys(AUDIT_ENTITY_KEY)) {
      expect(auditEntityText(en, table), table).toBe(auditEntityLabel(table));
      expect(auditEntityText(th, table), table).not.toBe(auditEntityLabel(table));
    }
  });

  it("covers the finance and user-admin codes the backend writes (Thai audit page showed English)", () => {
    const codes = [
      "CREATE_BILLING_NOTE", "UPDATE_BILLING_NOTE", "DELETE_BILLING_NOTE", "ISSUE_BILLING_NOTE", "VOID_BILLING_NOTE",
      "CREATE_SUPPLIER_BILL", "UPDATE_SUPPLIER_BILL", "DELETE_SUPPLIER_BILL", "ISSUE_SUPPLIER_BILL", "VOID_SUPPLIER_BILL",
      "CREATE_RECEIPT", "VOID_RECEIPT", "CREATE_PAYMENT_VOUCHER", "VOID_PAYMENT_VOUCHER",
      "USER_CREATE", "USER_UPDATE", "USER_PASSWORD_RESET", "PASSWORD_CHANGE", "PASSWORD_SET_ON_SERVER",
      "LOGIN_FAILED", "LOGIN_LIMIT_REACHED",
    ];
    for (const code of codes) expect(AUDIT_ACTION_KEY[code], code).toBeDefined();
    for (const table of ["billing_notes", "payment_receipts", "payment_vouchers", "supplier_bills"]) {
      expect(AUDIT_ENTITY_KEY[table], table).toBeDefined();
    }
    expect(auditActionText(th, "VOID_RECEIPT")).toBe("ยกเลิกใบเสร็จรับเงิน");
    expect(auditEntityText(th, "supplier_bills")).toBe("บิลผู้จำหน่าย");
  });

  it("unknown and empty codes fall back to the English helpers", () => {
    expect(auditActionText(th, "SOMETHING_NEW")).toBe("Something new");
    expect(auditEntityText(th, "weird_table")).toBe("weird table");
    expect(auditActionText(th, null)).toBe("—");
    expect(auditEntityText(th, null)).toBe("—");
  });
});

describe("auditKind (UI pack 3 timeline colours)", () => {
  it.each([
    ["USER_CREATE", "user"],
    ["PASSWORD_SET_ON_SERVER", "user"],
    ["LOGIN_FAILED", "user"],
    ["VOID_INVOICE", "void"],
    ["DELETE_QUOTATION", "void"],
    ["REMOVE_BANK_STATEMENT", "void"],
    ["SOFT_DELETE_PRODUCT", "void"],
    ["CANCEL_SALES_ORDER", "void"],
    ["REJECT_ADJUSTMENT_REQUEST", "void"],
    ["ISSUE_BILLING_NOTE", "issue"],
    ["CREATE_RECEIPT", "issue"],
    ["CREATE_PAYMENT_VOUCHER", "issue"],
    ["CREATE_PRODUCT", "make"],
    ["STOCK_IN", "make"],
    ["APPROVE_ADJUSTMENT_REQUEST", "make"],
  ])("%s is %s", (action, kind) => {
    expect(auditKind(action)).toBe(kind);
  });

  it("every mapped action falls in exactly one group, and an unknown or missing action is 'make'", () => {
    for (const action of Object.keys(AUDIT_ACTION_KEY)) {
      expect(["make", "issue", "void", "user"]).toContain(auditKind(action));
    }
    expect(auditKind(null)).toBe("make");
    expect(auditKind("SOMETHING_NEW")).toBe("make");
  });
});

