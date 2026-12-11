import { describe, expect, it } from "vitest";

import {
  addressPartsField,
  composeAddress,
  englishAreaNames,
  flatAddressForm,
  foldAddressKeys,
  searchThaiAddress,
} from "./thai-address";

const CHIANG_MAI = {
  line: "99/1 หมู่ 3 ถนนห้วยแก้ว",
  subdistrict: "สุเทพ",
  district: "เมืองเชียงใหม่",
  province: "เชียงใหม่",
  postal_code: "50200",
};
const BANGKOK = { line: "1 ถนนสุขุมวิท", subdistrict: "คลองเตย", district: "คลองเตย", province: "กรุงเทพมหานคร", postal_code: "10110" };

describe("composeAddress (same rule as app/core/thai_address.py)", () => {
  it("prints Thai addresses with full prefixes", () => {
    expect(composeAddress(CHIANG_MAI)).toBe(
      "99/1 หมู่ 3 ถนนห้วยแก้ว ตำบลสุเทพ อำเภอเมืองเชียงใหม่ จังหวัดเชียงใหม่ 50200",
    );
  });
  it("prints Bangkok with แขวง / เขต and no province prefix", () => {
    expect(composeAddress(BANGKOK)).toBe("1 ถนนสุขุมวิท แขวงคลองเตย เขตคลองเตย กรุงเทพมหานคร 10110");
    expect(composeAddress({ ...BANGKOK, province: "กทม." })).toContain("แขวงคลองเตย เขตคลองเตย");
  });
  it("keeps a prefix the user typed", () => {
    expect(composeAddress({ line: "5", subdistrict: "ต.ช้างเผือก", district: "อำเภอเมืองเชียงใหม่", province: "จ.เชียงใหม่" })).toBe(
      "5 ต.ช้างเผือก อำเภอเมืองเชียงใหม่ จ.เชียงใหม่",
    );
  });
  it("prints English comma-separated, and follows the requested style", () => {
    const en = { line: "1 Sukhumvit Rd", subdistrict: "Khlong Toei", district: "Khlong Toei", province: "Bangkok", postal_code: "10110" };
    expect(composeAddress(en)).toBe("1 Sukhumvit Rd, Khlong Toei, Khlong Toei, Bangkok 10110");
    expect(composeAddress(BANGKOK, "en")).toBe("1 ถนนสุขุมวิท, คลองเตย, คลองเตย, กรุงเทพมหานคร 10110");
  });
  it("skips empty parts, normalises Thai digits, and is empty when nothing is filled", () => {
    expect(composeAddress({ line: "  12  ซอยร่วมฤดี ", province: "เชียงราย" })).toBe("12 ซอยร่วมฤดี จังหวัดเชียงราย");
    expect(composeAddress({ postal_code: "๑๐๑๑๐" })).toBe("10110");
    expect(composeAddress({})).toBe("");
  });
});

describe("addressPartsField", () => {
  it("cleans parts, nulls blanks and is idempotent", () => {
    const out = addressPartsField.parse({ ...CHIANG_MAI, district: "  ", postal_code: " ๕๐๒๐๐ " });
    expect(out).toEqual({ ...CHIANG_MAI, district: null, postal_code: "50200" });
    expect(addressPartsField.parse(out)).toEqual(out);
  });
  it("is null when every part is empty, or when given null", () => {
    expect(addressPartsField.parse({ line: "", subdistrict: " ", district: "", province: "", postal_code: "" })).toBeNull();
    expect(addressPartsField.parse(null)).toBeNull();
    expect(addressPartsField.parse(undefined)).toBeNull();
  });
  it("refuses a postal code that is not 5 digits and parts that are too long", () => {
    for (const bad of ["1011", "101100", "10-110"]) {
      expect(addressPartsField.safeParse({ postal_code: bad }).success, bad).toBe(false);
    }
    expect(addressPartsField.safeParse({ line: "ก".repeat(301) }).success).toBe(false);
    expect(addressPartsField.safeParse({ province: "ก".repeat(101) }).success).toBe(false);
  });
});

describe("flat form keys", () => {
  it("flattens row parts and folds them back", () => {
    const flat = flatAddressForm("billing_address", { line: "1 Rd", postal_code: null });
    expect(flat).toEqual({
      "billing_address_parts.line": "1 Rd",
      "billing_address_parts.subdistrict": "",
      "billing_address_parts.district": "",
      "billing_address_parts.province": "",
      "billing_address_parts.postal_code": "",
    });
    expect(foldAddressKeys({ customer_name: "A", ...flat }, ["address", "billing_address"])).toEqual({
      customer_name: "A",
      billing_address_parts: { line: "1 Rd", subdistrict: "", district: "", province: "", postal_code: "" },
    });
    // already nested (the hook re-parses the parsed payload): unchanged
    const nested = { customer_name: "A", address_parts: null };
    expect(foldAddressKeys(nested, ["address"])).toEqual(nested);
  });
});

describe("Thai address dataset (thai-address-universal)", () => {
  it("finds a subdistrict by name and areas by postal code", async () => {
    expect(await searchThaiAddress("สุเทพ")).toEqual([
      { subdistrict: "สุเทพ", district: "เมืองเชียงใหม่", province: "เชียงใหม่", postal_code: "50200" },
    ]);
    const byCode = await searchThaiAddress("๑๐๑๑๐", 20);
    expect(byCode.length).toBeGreaterThan(1);
    expect(byCode.every((s) => s.postal_code === "10110")).toBe(true);
    expect(byCode).toContainEqual({ subdistrict: "คลองเตย", district: "คลองเตย", province: "กรุงเทพมหานคร", postal_code: "10110" });
  });
  it("lists names that start with what was typed first, and caps the list", async () => {
    const found = await searchThaiAddress("คลองเตย", 8);
    expect(found[0].subdistrict.startsWith("คลองเตย")).toBe(true);
    expect((await searchThaiAddress("บาง", 5)).length).toBe(5);
    expect(await searchThaiAddress("")).toEqual([]);
    expect(await searchThaiAddress("1")).toEqual([]); // one digit is too short to be useful
  });
  it("gives English area names and leaves the street line for the user", async () => {
    expect(await englishAreaNames(BANGKOK)).toEqual({
      line: "",
      subdistrict: "Khlong Toei",
      district: "Khlong Toei",
      province: "Bangkok",
      postal_code: "10110",
    });
  });
});
