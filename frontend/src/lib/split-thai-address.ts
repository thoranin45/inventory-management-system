import { ADDRESS_LIMITS, ADDRESS_PART_NAMES, emptyAddressParts, loadAddressData, toAsciiDigits, type AddressPartsValue } from "./thai-address";

/**
 * An address a customer typed in one go ("123 หมู่4 ต.หินตั้ง อ.บ้านไผ่ จ.ขอนแก่น 40110")
 * as the separate fields of the address form.
 *
 * The area is filled in only when exactly one subdistrict of the dataset fits what is
 * written. Then house number, moo, floor, room, soi and road are taken out where a word
 * says what they are, and the rest goes to "more details". In every other case the whole
 * text stays there as typed: an address in one field still arrives, a wrong district does not.
 */

const SUBDISTRICT = "ตำบล|ต\\.|แขวง";
const DISTRICT = "กิ่งอำเภอ|อำเภอ|อ\\.|เขต";
const PROVINCE = "จังหวัด|จ\\.";
const NAMES_AN_AREA = new RegExp(`${SUBDISTRICT}|${DISTRICT}|${PROVINCE}`);
const SHORT_PROVINCE: Record<string, string> = { กรุงเทพมหานคร: "กรุงเทพฯ|กรุงเทพ|กทม\\.?", พระนครศรีอยุธยา: "อยุธยา" };
/** A name ends here, or the next one starts without a space: "ต.หินตั้งอ.บ้านไผ่". */
const NAME_ENDS = `(?=$|[\\s,\\d]|${SUBDISTRICT}|${DISTRICT}|${PROVINCE}|กรุงเทพ|กทม)`;
const STREET_NAME = "(?:(?!ซอย|ซ\\.|ถนน|ถ\\.)[^\\s,])+";

const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Take a match out. A line break stays in its place, so what stood on either side is not read as one name. */
const cut = (text: string, { index, 0: { length } }: RegExpExecArray) => `${text.slice(0, index)}\n${text.slice(index + length)}`;

/** The text without this name and the word before it, or null when it is not written. */
function without(text: string, names: string, mark: string): string | null {
  for (const before of [`(?:${mark})\\s*`, "(?<=^|[\\s,])"]) {
    const found = new RegExp(`${before}(?:${names})${NAME_ENDS}`).exec(text);
    if (found) return cut(text, found);
  }
  return null;
}

type Area = Pick<AddressPartsValue, "subdistrict" | "district" | "province" | "postal_code">;

/** The one area that is written in the text, and what is left of the text without it. */
async function findArea(text: string): Promise<{ area: Area; rest: string } | null> {
  const codes: string[] = text.match(/(?<!\d)\d{5}(?!\d)/g) ?? [];
  const fits: { area: Area; rest: string; named: number }[] = [];
  for (const row of (await loadAddressData()).getDatabase()) {
    if (!text.includes(row.sub_district)) continue;
    const code = String(row.postal_code);
    if (codes.length > 0 && !codes.includes(code)) continue;
    let rest = without(text.replace(new RegExp(`(?<!\\d)${code}(?!\\d)`), "\n"), escaped(row.sub_district), SUBDISTRICT);
    if (rest === null) continue;
    // "อ.เมือง" is the district named after its province
    const district = row.district === `เมือง${row.province}` ? `${row.district}|เมือง` : escaped(row.district);
    const province = [row.province, SHORT_PROVINCE[row.province]].filter(Boolean).join("|");
    let named = codes.length;
    for (const [names, mark] of [[district, DISTRICT], [province, PROVINCE]]) {
      const shorter = without(rest, names, mark);
      if (shorter === null) continue;
      rest = shorter;
      named += 1;
    }
    // a subdistrict alone is not enough, and nothing may name another place
    if (named === 0 || NAMES_AN_AREA.test(rest)) continue;
    fits.push({ area: { subdistrict: row.sub_district, district: row.district, province: row.province, postal_code: code }, rest, named });
  }
  // "หินตั้ง บ้านไผ่": บ้านไผ่ is a subdistrict too, but then its district is not written
  const best = fits.filter((fit) => fit.named === Math.max(...fits.map(({ named }) => named)));
  return best.length === 1 ? best[0] : null;
}

export async function splitThaiAddress(typed: string): Promise<AddressPartsValue> {
  const whole = { ...emptyAddressParts(), line: typed.trim() };
  const found = await findArea(toAsciiDigits(whole.line)).catch(() => null); // the dataset did not load
  if (!found) return whole;

  let rest = found.rest;
  const take = (pattern: string) => {
    const match = new RegExp(pattern).exec(rest);
    if (!match) return "";
    rest = cut(rest, match);
    return match[1];
  };
  const parts: AddressPartsValue = {
    ...emptyAddressParts(),
    ...found.area,
    moo: take("(?:หมู่ที่|หมู่|ม\\.)\\s*(\\d{1,3})(?![\\d/])"),
    floor: take("ชั้น(?:ที่)?\\s*(\\d{1,3})(?![\\d/])"),
    room: take("ห้อง(?:เลขที่|ที่)?\\s*([A-Za-z]?\\d[\\w/-]*)"),
    house_no: take("^\\s*(?:บ้านเลขที่|เลขที่)?\\s*(\\d+(?:[/-]\\d+)*)(?=[\\s,]|$)"),
    road: take(`(?:ถนน|ถ\\.)\\s*(พระราม\\s*(?:ที่\\s*)?\\d+|${STREET_NAME})`),
    // "ซ.5", "ซอยสุขุมวิท 21"
    soi: take(`(?:ซอย|ซ\\.)\\s*(\\d+(?:/\\d+)?|${STREET_NAME}(?: +\\d+(?:/\\d+)?(?=[\\s,]|$))?)`),
  };
  const pieces = rest.split("\n").map((piece) => piece.replace(/[\s,]+/g, " ").trim()).filter(Boolean);
  const building = pieces.findIndex((piece) => /^(?:อาคาร|ตึก|คอนโด|หมู่บ้าน|มบ\.)/.test(piece));
  if (building >= 0) [parts.building] = pieces.splice(building, 1);
  parts.line = pieces.join(" ");
  return ADDRESS_PART_NAMES.every((name) => parts[name].length <= ADDRESS_LIMITS[name]) ? parts : whole;
}
