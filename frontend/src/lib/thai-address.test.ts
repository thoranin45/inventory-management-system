import { describe, expect, it } from "vitest";

import {
  ADDRESS_PART_NAMES,
  addressPartsField,
  composeAddress,
  emptyAddressParts,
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
const NO_DETAILS = { house_no: null, building: null, floor: null, room: null, moo: null, soi: null, road: null };
// UI pack 3c detail parts, same examples as tests/test_address_parts.py
const EMPIRE_TH = {
  house_no: "99/9", building: "อาคารเอ็มไพร์ทาวเวอร์", floor: "12", room: "1203", soi: "สุขุมวิท 21", road: "สุขุมวิท",
  subdistrict: "คลองเตยเหนือ", district: "วัฒนา", province: "กรุงเทพมหานคร", postal_code: "10110",
};
const EMPIRE_EN = {
  house_no: "99/9", building: "Empire Tower", floor: "12", room: "1203", soi: "Sukhumvit 21", road: "Sukhumvit",
  subdistrict: "Khlong Toei Nuea", district: "Watthana", province: "Bangkok", postal_code: "10110",
};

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
  it("prints the detail parts in form order with Thai prefixes (3c)", () => {
    expect(composeAddress(EMPIRE_TH)).toBe(
      "99/9 อาคารเอ็มไพร์ทาวเวอร์ ชั้น 12 ห้อง 1203 ซอยสุขุมวิท 21 ถนนสุขุมวิท แขวงคลองเตยเหนือ เขตวัฒนา กรุงเทพมหานคร 10110",
    );
    expect(
      composeAddress({
        house_no: "45", building: "หมู่บ้านสุขใจ", moo: "3", road: "ห้วยแก้ว", line: "ใกล้ตลาดเช้า",
        subdistrict: "สุเทพ", district: "เมืองเชียงใหม่", province: "เชียงใหม่",
      }),
    ).toBe("45 หมู่บ้านสุขใจ หมู่ที่ 3 ถนนห้วยแก้ว ใกล้ตลาดเช้า ตำบลสุเทพ อำเภอเมืองเชียงใหม่ จังหวัดเชียงใหม่");
    for (const typed of ["หมู่ 4", "ม.4", "ซ.ร่วมฤดี", "ถ.เพชรบุรี", "ชั้น 3", "ห้อง 12"]) {
      const part = typed.startsWith("ห") && typed.includes("มู่") ? "moo" : typed.startsWith("ม.") ? "moo"
        : typed.startsWith("ซ") ? "soi" : typed.startsWith("ถ") ? "road" : typed.startsWith("ชั้น") ? "floor" : "room";
      expect(composeAddress({ [part]: typed, province: "กรุงเทพมหานคร" }), typed).toBe(`${typed} กรุงเทพมหานคร`);
    }
  });
  it("prints the detail parts the English way (3c)", () => {
    expect(composeAddress(EMPIRE_EN)).toBe(
      "99/9 Empire Tower, Fl. 12, Rm. 1203, Soi Sukhumvit 21, Sukhumvit Rd., Khlong Toei Nuea, Watthana, Bangkok 10110",
    );
    expect(composeAddress({ house_no: "7", moo: "2", province: "Chiang Mai" })).toBe("7 Moo 2, Chiang Mai");
    expect(composeAddress({ house_no: "1", road: "Rama 4" })).toBe("1 Rama 4 Rd.");
    expect(composeAddress({ house_no: "1", road: "พระราม 4" })).toBe("1 ถนนพระราม 4");
    expect(composeAddress({ soi: "Soi 5", road: "Silom Rd", province: "Bangkok" })).toBe("Soi 5, Silom Rd, Bangkok");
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
    expect(out).toEqual({ ...NO_DETAILS, ...CHIANG_MAI, district: null, postal_code: "50200" });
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
    expect(addressPartsField.safeParse({ house_no: "1".repeat(31) }).success).toBe(false);
    expect(addressPartsField.safeParse({ moo: "1".repeat(11) }).success).toBe(false);
    expect(addressPartsField.safeParse({ soi: "ก".repeat(100) }).success).toBe(true);
  });
});

describe("flat form keys", () => {
  it("flattens row parts and folds them back", () => {
    const flat = flatAddressForm("billing_address", { line: "1 Rd", postal_code: null });
    expect(flat).toEqual(
      Object.fromEntries(ADDRESS_PART_NAMES.map((n) => [`billing_address_parts.${n}`, n === "line" ? "1 Rd" : ""])),
    );
    expect(foldAddressKeys({ customer_name: "A", ...flat }, ["address", "billing_address"])).toEqual({
      customer_name: "A",
      billing_address_parts: { ...emptyAddressParts(), line: "1 Rd" },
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
  it("gives English area names, copies the numbers and leaves names to type for the user", async () => {
    expect(await englishAreaNames({ ...emptyAddressParts(), ...BANGKOK, house_no: "1", moo: "3", floor: "2", room: "201",
      building: "อาคารเอ", soi: "สุขุมวิท 4", road: "สุขุมวิท" })).toEqual({
      ...emptyAddressParts(),
      house_no: "1",
      moo: "3",
      floor: "2",
      room: "201",
      subdistrict: "Khlong Toei",
      district: "Khlong Toei",
      province: "Bangkok",
      postal_code: "10110",
    });
  });
  it("looks each area up inside the one above it", async () => {
    // วัฒนา is also inside ทวีวัฒนา: a word translation picked the wrong district
    const en = await englishAreaNames({ ...emptyAddressParts(), ...EMPIRE_TH });
    expect(en.district).toBe("Watthana");
    expect(en.province).toBe("Bangkok");
    const cm = await englishAreaNames({ ...emptyAddressParts(), subdistrict: "ต.สุเทพ", district: "อ.เมืองเชียงใหม่",
      province: "จ.เชียงใหม่", postal_code: "50200" });
    expect([cm.subdistrict, cm.district, cm.province]).toEqual(["Suthep", "Mueang Chiang Mai", "Chiang Mai"]);
    // an unknown name stays as typed
    const odd = await englishAreaNames({ ...emptyAddressParts(), subdistrict: "ไม่มีจริง", district: "เมืองเชียงใหม่", province: "เชียงใหม่" });
    expect([odd.subdistrict, odd.district]).toEqual(["ไม่มีจริง", "Mueang Chiang Mai"]);
  });
});
