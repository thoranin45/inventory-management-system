"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";

import { useSession } from "@/components/session-provider";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/states";
import { isAdmin } from "@/lib/auth/permissions";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { NAV_ITEMS, SETTINGS_GROUPS, SETTINGS_HOME, groupNavItems } from "@/lib/nav";

/** What each setting is about, in one line. */
export const ABOUT_SETTING: Record<string, MessageKey> = {
  "company-profile": "settings.companyProfile",
  users: "settings.users",
  categories: "settings.categories",
  units: "settings.units",
  brands: "settings.brands",
  warehouses: "settings.warehouses",
  "discount-limit": "settings.discountLimit",
  "bank-accounts": "settings.bankAccounts",
  "accounting-setup": "settings.accountingSetup",
  imports: "settings.imports",
  integrations: "settings.integrations",
  audit: "settings.audit",
};

/** Everything that is set once and changed when needed, in one place (Admin only). */
export function SettingsHome() {
  const t = useT();
  const { user } = useSession();
  if (!isAdmin(user.role))
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title={t(SETTINGS_HOME.labelKey)} />
        <EmptyState title={t("gl.adminsOnlyTitle")} message={t("settings.adminsOnlyBody")} />
      </div>
    );
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t(SETTINGS_HOME.labelKey)} subtitle={t("settings.subtitle")} />
      {/* columns, not a grid: the groups are of different lengths and pack without gaps */}
      <div className="wc-view-in columns-[320px] gap-4">
        {SETTINGS_GROUPS.map((g) => (
          <section
            key={g.key}
            aria-labelledby={`settings-${g.key}`}
            className="mb-4 break-inside-avoid rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-2"
          >
            <h2 id={`settings-${g.key}`} className="px-3 pb-1 pt-2 text-[14px] font-semibold">
              {t(g.labelKey)}
            </h2>
            <ul>
              {groupNavItems(NAV_ITEMS, g).map((n) => (
                <li key={n.key}>
                  <Link
                    href={n.href}
                    className="group flex min-h-[56px] items-center gap-3 rounded-[var(--r-sm)] px-3 py-2 transition-colors duration-[var(--dur-1)] hover:bg-[var(--surface-sunken)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
                  >
                    <n.icon aria-hidden className="h-[18px] w-[18px] flex-none text-[var(--muted)] transition-colors duration-[var(--dur-1)] group-hover:text-[var(--accent)]" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13.5px] font-medium">{t(n.labelKey)}</span>
                      <span className="block text-[12.5px] text-[var(--muted)]">{t(ABOUT_SETTING[n.key])}</span>
                    </span>
                    <ChevronRight
                      aria-hidden
                      className="h-4 w-4 flex-none text-[var(--faint)] transition-transform duration-[var(--dur-1)] group-hover:translate-x-[2px] motion-reduce:transform-none"
                    />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
