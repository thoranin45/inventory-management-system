import { cn } from "@/lib/utils";

/** Legal-form words that say nothing about who the party is. */
const THAI_PREFIXES = ["ห้างหุ้นส่วนจำกัด", "บริษัท", "บจก.", "หจก.", "ร้าน", "คุณ"];

/**
 * Initials for a customer or supplier avatar (UI pack 3, canvas "Tables").
 * Latin names give the first letters of the first two words ("Green Leaf Café"
 * -> "GL"). Thai has no spaces between words and vowels can come before their
 * consonant, so a Thai name gives its first consonant after any legal-form
 * prefix ("บริษัท ครัวไทย จำกัด" -> "ค", "ร้านเจริญ" -> "จ").
 */
export function initialsOf(name: string | null | undefined): string {
  let rest = (name ?? "").trim();
  for (const prefix of THAI_PREFIXES) {
    if (rest.startsWith(prefix)) {
      rest = rest.slice(prefix.length).trim();
      break;
    }
  }
  const thai = rest.match(/[ก-ฮ]/);
  const firstLatin = rest.match(/[A-Za-z0-9]/);
  if (thai && (!firstLatin || rest.indexOf(thai[0]) < rest.indexOf(firstLatin[0]))) return thai[0];
  const words = rest.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w));
  const letters = words.slice(0, 2).map((w) => w.match(/[A-Za-z0-9]/)![0].toUpperCase());
  return letters.join("") || rest.slice(0, 1) || "?";
}

/** A small round badge with a party's initials, beside its name (decorative). */
export function InitialsAvatar({ name, className }: { name: string | null | undefined; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid h-7 w-7 flex-none place-items-center rounded-full bg-[var(--accent-subtle)] text-[11px] font-semibold text-[var(--accent)]",
        className,
      )}
    >
      {initialsOf(name)}
    </span>
  );
}
