import { describe, expect, it, vi } from "vitest";

import { splitThaiAddress } from "./split-thai-address";
import * as thaiAddress from "./thai-address";

/** Only the fields that were filled in. */
const split = async (typed: string) => Object.fromEntries(Object.entries(await splitThaiAddress(typed)).filter(([, v]) => v !== ""));

const HIN_TANG = { subdistrict: "หินตั้ง", district: "บ้านไผ่", province: "ขอนแก่น", postal_code: "40110" };
const KHLONG_TOEI_NUEA = { subdistrict: "คลองเตยเหนือ", district: "วัฒนา", province: "กรุงเทพมหานคร", postal_code: "10110" };

describe("splitThaiAddress", () => {
  it.each([
    ["with the usual short words", "123 หมู่4 ต.หินตั้ง อ.บ้านไผ่ จ.ขอนแก่น 40110"],
    ["with whole words", "บ้านเลขที่ 123 หมู่ที่ 4 ตำบลหินตั้ง อำเภอบ้านไผ่ จังหวัดขอนแก่น 40110"],
    ["with names only", "123 ม.4 หินตั้ง บ้านไผ่ ขอนแก่น 40110"],
    ["without spaces", "123ม.4ต.หินตั้งอ.บ้านไผ่จ.ขอนแก่น40110"],
    ["on several lines", "123 หมู่ 4\nต.หินตั้ง, อ.บ้านไผ่\nจ.ขอนแก่น, 40110"],
    ["with Thai digits", "๑๒๓ หมู่ ๔ ต.หินตั้ง อ.บ้านไผ่ จ.ขอนแก่น ๔๐๑๑๐"],
    ["without a postal code", "123 หมู่ 4 ต.หินตั้ง อ.บ้านไผ่ จ.ขอนแก่น"],
    ["with the subdistrict and the postal code", "123 หมู่ 4 ต.หินตั้ง 40110"],
  ])("fills every field of an address %s", async (_, typed) => {
    expect(await split(typed)).toEqual({ house_no: "123", moo: "4", ...HIN_TANG });
  });

  it("reads a Bangkok address with building, floor, room, soi and road", async () => {
    const details = { house_no: "99/9", building: "อาคารเอ็มไพร์ทาวเวอร์", floor: "12", room: "1203", soi: "สุขุมวิท 21", road: "สุขุมวิท" };
    expect(await split("99/9 อาคารเอ็มไพร์ทาวเวอร์ ชั้น 12 ห้อง 1203 ซ.สุขุมวิท 21 ถ.สุขุมวิท แขวงคลองเตยเหนือ เขตวัฒนา กทม. 10110")).toEqual({
      ...details, ...KHLONG_TOEI_NUEA,
    });
    expect(await split("1 ซอย 5 ถนนพระราม 4 แขวงคลองเตย เขตคลองเตย กรุงเทพฯ 10110")).toEqual({
      house_no: "1", soi: "5", road: "พระราม 4", subdistrict: "คลองเตย", district: "คลองเตย", province: "กรุงเทพมหานคร", postal_code: "10110",
    });
  });

  it("knows อ.เมือง as the district named after its province", async () => {
    expect(await split("5 ถ.ห้วยแก้ว ต.สุเทพ อ.เมือง จ.เชียงใหม่ 50200")).toEqual({
      house_no: "5", road: "ห้วยแก้ว", subdistrict: "สุเทพ", district: "เมืองเชียงใหม่", province: "เชียงใหม่", postal_code: "50200",
    });
  });

  it("keeps what it has no field for", async () => {
    expect(await split("123 หมู่ 4 ต.หินตั้ง อ.บ้านไผ่ จ.ขอนแก่น 40110 ใกล้วัด โทร 081-234-5678")).toEqual({
      house_no: "123", moo: "4", ...HIN_TANG, line: "ใกล้วัด โทร 081-234-5678",
    });
    expect(await split("7 หมู่บ้านสุขใจ ซ.3 ต.หินตั้ง 40110 ฝากไว้ที่ป้อมยาม")).toEqual({
      house_no: "7", building: "หมู่บ้านสุขใจ", soi: "3", ...HIN_TANG, line: "ฝากไว้ที่ป้อมยาม",
    });
  });

  it.each([
    ["the postal code belongs to another place", "123 หมู่ 4 ต.หินตั้ง อ.บ้านไผ่ จ.ขอนแก่น 10110"],
    ["the district is spelled wrong", "123 หมู่ 4 ต.หินตั้ง อ.บ้านไผ จ.ขอนแก่น 40110"],
    ["two places have this name", "123 หมู่ 4 ต.หินตั้ง"],
    ["the subdistrict is missing", "123 หมู่ 4 อ.บ้านไผ่ จ.ขอนแก่น 40110"],
    ["it is in English", "123 Moo 4, Hin Tang, Ban Phai, Khon Kaen 40110"],
    ["it is no address", "ส่งที่เดิมครับ"],
  ])("leaves the whole text as typed when %s", async (_, typed) => {
    expect(await split(typed)).toEqual({ line: typed });
  });

  it("leaves the whole text as typed when the areas can't be loaded, and an empty one empty", async () => {
    expect(await split(" ")).toEqual({});
    const load = vi.spyOn(thaiAddress, "loadAddressData").mockRejectedValue(new Error("offline"));
    expect(await split("123 หมู่ 4 ต.หินตั้ง 40110")).toEqual({ line: "123 หมู่ 4 ต.หินตั้ง 40110" });
    load.mockRestore();
  });
});
