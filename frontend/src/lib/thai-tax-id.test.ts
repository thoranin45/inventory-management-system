import { describe, expect, it } from "vitest";

import {
  asciiDigits,
  cleanBranchCode,
  cleanPromptPayId,
  cleanTaxId,
  formatPromptPayId,
  formatTaxId,
  isValidPromptPayId,
  isValidThaiTaxId,
} from "./thai-tax-id";
import { branchCodeField, creditTermField, promptPayField, taxIdField } from "./api/schemas/finance-fields";
import { customerInput } from "./api/schemas/master-data";
import { companyProfileInput } from "./api/schemas/company-profile";

// Same fixtures as the backend tests (tests/test_customer_tax_fields.py).
const VALID = "0105536092641";

describe("Thai tax ID helpers (mirror the backend)", () => {
  it("checks the check digit", () => {
    expect(isValidThaiTaxId(VALID)).toBe(true);
    expect(isValidThaiTaxId("0105536092642")).toBe(false);
    expect(isValidThaiTaxId("010553609264")).toBe(false);
    expect(isValidThaiTaxId("01055360926410")).toBe(false);
    expect(isValidThaiTaxId("01055360926a1")).toBe(false);
  });

  it("cleans Thai numerals, dashes and spaces; blank is null", () => {
    expect(asciiDigits("๐๑๒๓๔๕๖๗๘๙")).toBe("0123456789");
    expect(cleanTaxId("0-1055-36092-64-1")).toBe(VALID);
    expect(cleanTaxId(" 0105 5360 92641 ")).toBe(VALID);
    expect(cleanTaxId("   ")).toBeNull();
    expect(cleanBranchCode(" ๐๐๐๐๐ ")).toBe("00000");
    expect(cleanBranchCode("")).toBeNull();
  });

  it("formats 13 digits with the usual grouping and leaves anything else alone", () => {
    expect(formatTaxId(VALID)).toBe("0-1055-36092-64-1");
    expect(formatTaxId("123")).toBe("123");
    expect(formatTaxId(null)).toBe("");
  });
});

describe("finance form fields", () => {
  it("tax ID: blank → null, valid → digits, invalid → message", () => {
    expect(taxIdField.parse("")).toBeNull();
    expect(taxIdField.parse(undefined)).toBeNull();
    expect(taxIdField.parse("๐-๑๐๕๕-๓๖๐๙๒-๖๔-๑")).toBe(VALID);
    const r = taxIdField.safeParse("0105536092642");
    expect(r.success).toBe(false);
    expect(r.error!.issues[0].message).toBe("Enter a valid 13-digit Thai tax ID");
    // Arabic-Indic digits are not accepted (the backend refuses them too)
    expect(taxIdField.safeParse("٠١٠٥٥٣٦٠٩٢٦٤١").success).toBe(false);
  });

  it("branch code: exactly 5 digits", () => {
    expect(branchCodeField.parse("00000")).toBe("00000");
    expect(branchCodeField.parse("")).toBeNull();
    expect(branchCodeField.safeParse("0001").success).toBe(false);
    expect(branchCodeField.safeParse("0000a").success).toBe(false);
  });

  it("credit term: whole days 0..365, blank → null", () => {
    expect(creditTermField.parse("")).toBeNull();
    expect(creditTermField.parse("0")).toBe(0);
    expect(creditTermField.parse(" 30 ")).toBe(30);
    expect(creditTermField.parse("365")).toBe(365);
    for (const bad of ["366", "-1", "1.5", "abc", "1000"]) expect(creditTermField.safeParse(bad).success, bad).toBe(false);
  });

  it("every field is idempotent: the mutation hook re-parses the parsed form", () => {
    const form = {
      customer_name: " Acme ",
      phone: "",
      email: "",
      // UI pack 3b: the form keeps address parts under flat keys
      "address_parts.line": "",
      "address_parts.subdistrict": "",
      "address_parts.district": "",
      "address_parts.province": "",
      "address_parts.postal_code": "",
      tax_id: "0-1055-36092-64-1",
      branch_code: "00000",
      "billing_address_parts.line": "",
      credit_term_days: "30",
    };
    const once = customerInput.parse(form);
    expect(once).toEqual({
      customer_name: "Acme",
      phone: undefined,
      email: undefined,
      address_parts: null,
      tax_id: VALID,
      branch_code: "00000",
      billing_address_parts: null,
      credit_term_days: 30,
      // C1: a company unless chosen otherwise; blank handles are sent as null so an edit can clear them
      customer_type: "JURISTIC",
      line_id: null,
      facebook: null,
    });
    expect(customerInput.parse(once)).toEqual(once);
  });

  it("C1: a person is sent without a branch code, typed handles trimmed, idempotently", () => {
    const once = customerInput.parse({
      customer_name: "สมหญิง",
      customer_type: "INDIVIDUAL",
      branch_code: "00001",
      line_id: "  somying ",
      facebook: "",
    });
    expect(once).toMatchObject({ customer_type: "INDIVIDUAL", branch_code: null, line_id: "somying", facebook: null });
    expect(customerInput.parse(once)).toEqual(once);
  });

  it("a blank tax field is sent as null so an edit can clear it", () => {
    const out = customerInput.parse({
      customer_name: "Acme",
      tax_id: "",
      branch_code: "",
      "billing_address_parts.line": "",
      credit_term_days: "",
    });
    expect(out.tax_id).toBeNull();
    expect(out.branch_code).toBeNull();
    expect(out.billing_address_parts).toBeNull();
    expect(out.credit_term_days).toBeNull();
    expect(JSON.parse(JSON.stringify(out))).toMatchObject({ tax_id: null, credit_term_days: null });
  });

  it("company profile: full payload, VAT rate format checked", () => {
    const base = {
      legal_name_th: "บริษัท ตัวอย่าง จำกัด",
      legal_name_en: "",
      tax_id: VALID,
      branch_code: "00000",
      address_th_parts: { line: "", subdistrict: "", district: "", province: "", postal_code: "" },
      address_en_parts: { line: "", subdistrict: "", district: "", province: "", postal_code: "" },
      phone: "",
      email: "",
      vat_registered: false,
      vat_rate: "7.00",
      prices_include_vat: false,
      default_credit_days: "30",
    };
    expect(companyProfileInput.parse(base)).toEqual({
      ...base,
      legal_name_en: null,
      address_th_parts: null,
      address_en_parts: null,
      phone: null,
      email: null,
      default_credit_days: 30,
      promptpay_id: null,
    });
    expect(companyProfileInput.safeParse({ ...base, default_credit_days: "366" }).success).toBe(false);
    for (const bad of ["", "101", "7.001", "abc", "-1"]) {
      expect(companyProfileInput.safeParse({ ...base, vat_rate: bad }).success, bad).toBe(false);
    }
    expect(companyProfileInput.safeParse({ ...base, email: "nope" }).success).toBe(false);
  });
});

describe("I3: PromptPay id (mirrors normalize_promptpay_id)", () => {
  it("takes a checked 13-digit tax id or a 10-digit mobile starting with 0", () => {
    expect(cleanPromptPayId(" 081-234-5678 ")).toBe("0812345678");
    expect(cleanPromptPayId("๐๑๐๕๕๓๖๐๙๒๖๔๑")).toBe("0105536092641");
    expect(cleanPromptPayId("  ")).toBeNull();
    expect(isValidPromptPayId("0812345678")).toBe(true);
    expect(isValidPromptPayId("0105536092641")).toBe(true);
    for (const bad of ["0105536092640", "1812345678", "081234567", "012345678901234", "08x2345678"]) {
      expect(isValidPromptPayId(bad), bad).toBe(false);
    }
  });

  it("formats both kinds for display", () => {
    expect(formatPromptPayId("0812345678")).toBe("081-234-5678");
    expect(formatPromptPayId("0105536092641")).toBe("0-1055-36092-64-1");
    expect(formatPromptPayId(null)).toBe("");
  });

  it("the form field sends digits, null when blank, and refuses a typo", () => {
    expect(promptPayField.parse("0-1055-36092-64-1")).toBe("0105536092641");
    expect(promptPayField.parse("")).toBeNull();
    expect(promptPayField.parse(null)).toBeNull();
    const bad = promptPayField.safeParse("0105536092640");
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0].message).toBe(
      "Enter a valid 13-digit tax ID or a 10-digit mobile number starting with 0",
    );
  });
});

