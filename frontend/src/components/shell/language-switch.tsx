"use client";

import { toast } from "sonner";

import type { Locale } from "@/lib/i18n/config";
import { useI18n } from "@/lib/i18n/client";
import { DICTIONARIES, translate, type MessageKey } from "@/lib/i18n/translate";
import { cn } from "@/lib/utils";

/** Native-script labels (decision D3: "ไทย | EN"); each marked with its own language. */
export const LANGUAGE_OPTIONS: { value: Locale; label: string; titleKey: MessageKey }[] = [
  { value: "th", label: "ไทย", titleKey: "shell.langThTitle" },
  { value: "en", label: "EN", titleKey: "shell.langEnTitle" },
];

/** The language in use and the way to change it, shared by the switch and the account menu. */
export function useLanguageChoice() {
  const { locale, t, setLocale } = useI18n();

  async function choose(next: Locale) {
    if (next === locale) return;
    const outcome = await setLocale(next);
    // a newer choice replaced this one: only the latest choice is announced
    if (outcome === "superseded") return;
    // announce in the NEW language (sonner renders an aria-live region)
    const dict = DICTIONARIES[next];
    if (outcome === "saved") toast.success(translate(dict, "shell.languageChanged"));
    else toast.warning(translate(dict, "shell.languageSaveFailed"));
  }

  return { locale, t, choose };
}

/* The capsule: a rounded track with a light thumb that slides under the language in use. */
export const LANGUAGE_TRACK =
  "relative inline-grid flex-none grid-cols-2 rounded-[var(--r-full)] bg-[var(--border)] p-[3px]";
export const LANGUAGE_OPTION =
  "relative grid h-7 min-w-[46px] cursor-pointer select-none place-items-center rounded-[var(--r-full)] px-[10px] text-[12px] font-semibold tracking-[0.02em] text-[var(--muted)] transition-colors duration-[var(--dur-2)] hover:text-[var(--foreground)] max-[1023.98px]:h-11 max-[1023.98px]:min-w-14 max-[1023.98px]:text-[14px]";

export function LanguageThumb({ locale }: { locale: Locale }) {
  return (
    <span
      aria-hidden
      className={cn(
        "absolute inset-y-[3px] left-[3px] w-[calc(50%-3px)] rounded-[var(--r-full)] bg-[var(--switch-thumb)] shadow-[0_1px_3px_rgba(13,22,36,0.22)] transition-transform duration-[var(--dur-3)] ease-[var(--ease-out-soft)] motion-reduce:transition-none",
        locale === LANGUAGE_OPTIONS[1].value && "translate-x-full",
      )}
    />
  );
}

/**
 * The language switch of the pages without an account menu (login, first
 * password): a labelled group of two toggle buttons, 28 px tall on desktop, 44 px
 * on tablet and phone. Signed in, the account menu has the same capsule. Switching
 * keeps everything the user typed: it only changes the language state.
 */
export function LanguageSwitch({ className }: { className?: string }) {
  const { locale, t, choose } = useLanguageChoice();

  return (
    <div
      role="group"
      aria-label={t("shell.language")}
      className={cn(LANGUAGE_TRACK, className)}
    >
      <LanguageThumb locale={locale} />
      {LANGUAGE_OPTIONS.map((o) => {
        const pressed = locale === o.value;
        return (
          <button
            key={o.value}
            type="button"
            lang={o.value}
            aria-pressed={pressed}
            title={t(o.titleKey)}
            onClick={() => void choose(o.value)}
            className={cn(
              LANGUAGE_OPTION,
              "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus)]",
              pressed && "text-[var(--foreground)]",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
