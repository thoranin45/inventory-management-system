import { z } from "zod";

/**
 * UI pack 3b/3c: an address as separate parts. 3c (migration i01) added
 * house number, building / village, floor, room, moo, soi and road, in the
 * order of the Revenue Department and Thailand Post forms; the 3b street
 * line stays as "more details" and keeps every address written before 3c
 * whole (nothing is split by guessing).
 *
 * The API keeps the printed one-line address and writes it from these parts
 * on every save (app/core/thai_address.py). `composeAddress` here is the same
 * rule, used only to preview on screen what will print on documents.
 *
 * Suggestions come from the `thai-address-universal` dataset (ISC licence,
 * Owner approved 2026-12-11; see ./thai-address-LICENSE.md). It is loaded on
 * first use, never on page load, and is a typing aid only: every part stays
 * free text, so a missing or renamed area never blocks saving.
 */

export const DETAIL_PART_NAMES = ["house_no", "building", "floor", "room", "moo", "soi", "road"] as const;
export type DetailPartName = (typeof DETAIL_PART_NAMES)[number];
export const ADDRESS_PART_NAMES = [...DETAIL_PART_NAMES, "line", "subdistrict", "district", "province", "postal_code"] as const;
export type AddressPartName = (typeof ADDRESS_PART_NAMES)[number];
export type AddressPartsValue = Record<AddressPartName, string>;
export type AddressStyle = "auto" | "th" | "en";

export const POSTAL_CODE_MESSAGE = "Postal code must be 5 digits";
export const ADDRESS_LIMITS: Record<AddressPartName, number> = {
  house_no: 30,
  building: 150,
  floor: 20,
  room: 20,
  moo: 10,
  soi: 100,
  road: 100,
  line: 300,
  subdistrict: 100,
  district: 100,
  province: 100,
  postal_code: 5,
};

export function emptyAddressParts(): AddressPartsValue {
  return Object.fromEntries(ADDRESS_PART_NAMES.map((n) => [n, ""])) as AddressPartsValue;
}

/** API parts (nullable) → form value (strings). */
export function addressPartsToForm(
  parts: Partial<Record<AddressPartName, string | null | undefined>> | null | undefined,
): AddressPartsValue {
  const out = emptyAddressParts();
  if (!parts) return out;
  for (const name of ADDRESS_PART_NAMES) out[name] = parts[name] ?? "";
  return out;
}

const THAI_DIGITS = "๐๑๒๓๔๕๖๗๘๙";
export const toAsciiDigits = (v: string) => v.replace(/[๐-๙]/g, (d) => String(THAI_DIGITS.indexOf(d)));
const THAI_CHAR = /[฀-๿]/;
const BANGKOK = new Set(["กรุงเทพมหานคร", "กรุงเทพฯ", "กรุงเทพ", "กทม.", "กทม"]);
const PREFIX: Record<"subdistrict" | "district" | "province", [string, string]> = {
  subdistrict: ["ตำบล", "แขวง"],
  district: ["อำเภอ", "เขต"],
  province: ["จังหวัด", ""],
};
const TYPED_PREFIX: Record<"subdistrict" | "district" | "province", string[]> = {
  subdistrict: ["ตำบล", "ต.", "แขวง"],
  district: ["อำเภอ", "อ.", "เขต", "กิ่งอำเภอ"],
  province: ["จังหวัด", "จ."],
};

// Detail parts: [printed prefix, prefixes a typed value may already carry]
const TH_DETAIL: Record<"floor" | "room" | "moo" | "soi" | "road", [string, string[]]> = {
  floor: ["ชั้น ", ["ชั้น"]],
  room: ["ห้อง ", ["ห้อง"]],
  moo: ["หมู่ที่ ", ["หมู่", "ม."]],
  soi: ["ซอย", ["ซอย", "ซ.", "ตรอก"]],
  road: ["ถนน", ["ถนน", "ถ."]],
};
const EN_DETAIL: Record<"floor" | "room" | "moo" | "soi", [string, string[]]> = {
  floor: ["Fl. ", ["fl", "floor"]],
  room: ["Rm. ", ["rm", "room", "unit"]],
  moo: ["Moo ", ["moo", "village no"]],
  soi: ["Soi ", ["soi", "lane"]],
};
const EN_ROAD_ENDINGS = ["road", "rd", "rd.", "street", "st", "st.", "avenue", "ave", "ave.", "highway", "hwy"];
const STREET_PARTS = ["floor", "room", "moo", "soi", "road"] as const;

function detailTh(value: string, name: (typeof STREET_PARTS)[number]): string {
  const [prefix, typed] = TH_DETAIL[name];
  return typed.some((x) => value.startsWith(x)) ? value : `${prefix}${value}`;
}

function detailEn(value: string, name: (typeof STREET_PARTS)[number]): string {
  const lower = value.toLowerCase();
  if (name === "road") return EN_ROAD_ENDINGS.some((x) => lower.endsWith(x)) ? value : `${value} Rd.`;
  const [prefix, typed] = EN_DETAIL[name];
  return typed.some((x) => lower.startsWith(x)) ? value : `${prefix}${value}`;
}

/** One part as the API stores it: trimmed, inner spaces collapsed, blank → null. */
function clean(name: AddressPartName, value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  let v = value.includes("\n") ? value.trim() : value.split(/\s+/).filter(Boolean).join(" ");
  if (name === "postal_code") v = toAsciiDigits(v).replace(/\s/g, "");
  return v ? v : null;
}

/** The printed one-line address (same rule as the API), or "" when empty. */
export function composeAddress(parts: Partial<AddressPartsValue>, style: AddressStyle = "auto"): string {
  const p = Object.fromEntries(ADDRESS_PART_NAMES.map((n) => [n, clean(n, parts[n])])) as Record<
    AddressPartName,
    string | null
  >;
  if (ADDRESS_PART_NAMES.every((n) => p[n] === null)) return "";
  const area = [p.subdistrict, p.district, p.province];
  const scriptOf = area.some((v) => v !== null) ? area : ADDRESS_PART_NAMES.map((n) => p[n]);
  const thai = style === "th" || (style === "auto" && scriptOf.some((v) => v !== null && THAI_CHAR.test(v)));
  if (thai) {
    const province = (p.province ?? "").replace(/^จังหวัด/, "").replace(/^จ\./, "").trim();
    const bangkok = BANGKOK.has(province);
    const pieces: (string | null)[] = [p.house_no, p.building];
    for (const name of STREET_PARTS) {
      const v = p[name];
      if (v) pieces.push(detailTh(v, name));
    }
    pieces.push(p.line);
    for (const name of ["subdistrict", "district", "province"] as const) {
      const v = p[name];
      if (!v) continue;
      pieces.push(TYPED_PREFIX[name].some((x) => v.startsWith(x)) ? v : `${PREFIX[name][bangkok ? 1 : 0]}${v}`);
    }
    pieces.push(p.postal_code);
    return pieces.filter(Boolean).join(" ");
  }
  const street: string[] = STREET_PARTS.filter((n) => p[n]).map((n) => detailEn(p[n]!, n));
  if (p.line) street.push(p.line);
  if (p.building || street.length === 0) {
    street.unshift([p.house_no, p.building].filter(Boolean).join(" "));
  } else if (p.house_no) {
    // "1 Rama 4 Rd.", "7 Moo 2": the number leads the first street piece
    street[0] = `${p.house_no} ${street[0]}`;
  }
  const head = [...street, p.subdistrict, p.district, p.province].filter(Boolean).join(", ");
  return [head, p.postal_code].filter(Boolean).join(" ");
}

/** "address" → { line: "address_parts.line", ... }: the form keys of one address. */
export function addressFormKeys(textAttr: string): Record<AddressPartName, string> {
  return Object.fromEntries(ADDRESS_PART_NAMES.map((n) => [n, `${textAttr}_parts.${n}`])) as Record<
    AddressPartName,
    string
  >;
}

/**
 * Form field for one address. Accepts the form value (strings), the API's
 * nullable parts or null, and outputs the parts with blanks as null, or null
 * when every part is empty (which clears the address on save). Idempotent:
 * the mutation hooks parse the already-parsed payload a second time.
 */
export const addressPartsField = z
  .preprocess(
    (v) => {
      if (v === null || v === undefined) return null;
      if (typeof v !== "object") return v;
      const src = v as Record<string, unknown>;
      return Object.fromEntries(
        ADDRESS_PART_NAMES.map((n) => [n, clean(n, typeof src[n] === "string" ? (src[n] as string) : null)]),
      );
    },
    z
      .object({
        house_no: z.string().max(ADDRESS_LIMITS.house_no, "House number must be 30 characters or fewer").nullable(),
        building: z.string().max(ADDRESS_LIMITS.building, "Building must be 150 characters or fewer").nullable(),
        floor: z.string().max(ADDRESS_LIMITS.floor, "Floor must be 20 characters or fewer").nullable(),
        room: z.string().max(ADDRESS_LIMITS.room, "Room must be 20 characters or fewer").nullable(),
        moo: z.string().max(ADDRESS_LIMITS.moo, "Moo must be 10 characters or fewer").nullable(),
        soi: z.string().max(ADDRESS_LIMITS.soi, "Soi must be 100 characters or fewer").nullable(),
        road: z.string().max(ADDRESS_LIMITS.road, "Road must be 100 characters or fewer").nullable(),
        line: z.string().max(ADDRESS_LIMITS.line, "Address must be 300 characters or fewer").nullable(),
        subdistrict: z.string().max(100, "Subdistrict must be 100 characters or fewer").nullable(),
        district: z.string().max(100, "District must be 100 characters or fewer").nullable(),
        province: z.string().max(100, "Province must be 100 characters or fewer").nullable(),
        postal_code: z
          .string()
          .regex(/^[0-9]{5}$/, POSTAL_CODE_MESSAGE)
          .nullable(),
      })
      .nullable(),
  )
  .transform((v) => (v && ADDRESS_PART_NAMES.some((n) => v[n] !== null) ? v : null));

export type AddressPartsPayload = z.output<typeof addressPartsField>;

/**
 * The master-data forms keep each part under a flat key such as
 * "address_parts.line" (so zod and API error paths match the inputs). This
 * folds those keys back into `{ address_parts: {...} }` before validation;
 * input that already has the nested object passes through unchanged.
 */
export function foldAddressKeys(input: unknown, textAttrs: string[]): unknown {
  if (!input || typeof input !== "object") return input;
  const src = input as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const nested: Record<string, Record<string, unknown>> = {};
  for (const [key, value] of Object.entries(src)) {
    const attr = textAttrs.find((a) => key.startsWith(`${a}_parts.`));
    if (attr) {
      (nested[attr] ??= {})[key.slice(attr.length + "_parts.".length)] = value;
    } else {
      out[key] = value;
    }
  }
  for (const attr of textAttrs) if (nested[attr] && !(`${attr}_parts` in out)) out[`${attr}_parts`] = nested[attr];
  return out;
}

/** Row parts → flat form keys (see `foldAddressKeys`). */
export function flatAddressForm(
  textAttr: string,
  parts: Partial<Record<AddressPartName, string | null | undefined>> | null | undefined,
): Record<string, string> {
  const value = addressPartsToForm(parts);
  const keys = addressFormKeys(textAttr);
  return Object.fromEntries(ADDRESS_PART_NAMES.map((n) => [keys[n], value[n]]));
}

/* ------------------------------------------------------------ suggestions */

export interface AddressSuggestion {
  subdistrict: string;
  district: string;
  province: string;
  postal_code: string;
}

type Dataset = typeof import("thai-address-universal");
let dataset: Promise<Dataset> | null = null;

/** Load the dataset once (a separate chunk, ~400 KB) with Thai names active. */
export function loadAddressData(): Promise<Dataset> {
  dataset ??= import("thai-address-universal").then(async (m) => {
    await m.setEngMode(false);
    return m;
  });
  dataset.catch(() => {
    dataset = null; // a failed chunk load may be retried on the next keystroke
  });
  return dataset;
}

/** Warm the dataset up when an address form opens, so the first suggestion is instant. */
export function preloadAddressData(): void {
  void loadAddressData().catch(() => undefined);
}

/**
 * Areas matching what was typed: digits search postal codes, anything else
 * searches subdistrict names (Thai). Prefix matches first, at most `limit`.
 */
export async function searchThaiAddress(query: string, limit = 8): Promise<AddressSuggestion[]> {
  const q = toAsciiDigits(query.trim());
  if (!q || (/^[0-9]+$/.test(q) ? q.length < 2 : q.length < 1)) return [];
  const m = await loadAddressData();
  const rows = /^[0-9]+$/.test(q)
    ? await m.searchAddressByPostalCode(q, 60)
    : await m.searchAddressBySubDistrict(q, 200);
  const seen = new Set<string>();
  const out: AddressSuggestion[] = [];
  const key = (r: { sub_district: string; postal_code: string }) => (/^[0-9]+$/.test(q) ? r.postal_code : r.sub_district);
  const ranked = [...rows].sort((a, b) => Number(!key(a).startsWith(q)) - Number(!key(b).startsWith(q)));
  for (const r of ranked) {
    const s = { subdistrict: r.sub_district, district: r.district, province: r.province, postal_code: String(r.postal_code) };
    const id = `${s.subdistrict}|${s.district}|${s.province}|${s.postal_code}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(s);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * The company's English address from its Thai one (UI pack 3c). Numbers
 * carry over as they are (house number, moo, floor, room) and the area names
 * are translated from the dataset; building, soi and road are names the user
 * writes in English, so they stay empty and the form shows the Thai value as
 * a hint. Names with no English counterpart in the dataset stay as they are.
 */
export async function englishAreaNames(parts: AddressPartsValue): Promise<AddressPartsValue> {
  const m = await loadAddressData();
  // Look the area up level by level (province, then its districts, then their
  // subdistricts): a word-by-word translation picked the wrong place for names
  // inside other names (วัฒนา gave "Thawi Watthana").
  const bare = (v: string, prefixes: string[]) => {
    const t = v.trim();
    const p = prefixes.find((x) => t.startsWith(x));
    return (p ? t.slice(p.length) : t).trim();
  };
  const provinceTh = bare(parts.province, TYPED_PREFIX.province);
  const districtTh = bare(parts.district, TYPED_PREFIX.district);
  const subdistrictTh = bare(parts.subdistrict, TYPED_PREFIX.subdistrict);
  const provinces = provinceTh ? await m.getProvinces() : [];
  const province = provinces.find((p) => p.nameTh === (BANGKOK.has(provinceTh) ? "กรุงเทพมหานคร" : provinceTh));
  const districts = province && districtTh ? await m.getDistricts(province.code) : [];
  const district = districts.find((d) => d.nameTh === districtTh);
  const subdistricts = district && subdistrictTh ? await m.getSubDistricts(district.code) : [];
  const matches = subdistricts.filter((s) => s.nameTh === subdistrictTh);
  const subdistrict = matches.find((s) => s.postalCode === parts.postal_code.trim()) ?? matches[0];
  return {
    ...emptyAddressParts(),
    house_no: parts.house_no,
    moo: parts.moo,
    floor: parts.floor,
    room: parts.room,
    // a name the dataset does not know stays as typed, for the user to write in English
    subdistrict: subdistrict?.nameEn ?? parts.subdistrict.trim(),
    district: district?.nameEn ?? parts.district.trim(),
    province: province?.nameEn ?? parts.province.trim(),
    postal_code: parts.postal_code,
  };
}

/** The parts a user writes in English by hand after "fill from the Thai address". */
export const ENGLISH_BY_HAND: readonly DetailPartName[] = ["building", "soi", "road"];
