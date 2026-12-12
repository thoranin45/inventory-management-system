"use client";

import Link from "next/link";

import { Panel, PanelHead } from "@/components/ui/panel";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { formatDisplayDate } from "@/lib/business-date";
import { NEAR_EXPIRY_WINDOW_DAYS, type ExpiryBuckets, type ExpiryLot } from "@/lib/dashboard-metrics";
import { formatCount, formatQty } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { cn } from "@/lib/utils";
import { useExpiryBucketsQuery } from "./dashboard-data";

type Tone = "danger" | "warning" | "info" | "success";

/** The five buckets: count and wording carry the state together with the tone, never colour alone. */
const BUCKETS: { key: keyof ExpiryBuckets; label: MessageKey; chip: MessageKey; tone: Tone }[] = [
  { key: "expired", label: "dashboard.expExpired", chip: "dashboard.expChipExpired", tone: "danger" },
  { key: "d30", label: "dashboard.expD30", chip: "dashboard.expChipD30", tone: "warning" },
  { key: "d60", label: "dashboard.expD60", chip: "dashboard.expChipD60", tone: "warning" },
  { key: "d90", label: "dashboard.expD90", chip: "dashboard.expChipD90", tone: "info" },
  { key: "later", label: "dashboard.expLater", chip: "dashboard.expChipLater", tone: "success" },
];

/**
 * UI pack 3c (board 17) — "Expiry": lots that still hold stock, by days to
 * expiry on the business calendar, then the lots to act on first with their
 * product and unit. Lots are counted, not quantities, because products are
 * kept in different units.
 */
export function ExpiryHorizon() {
  const { t } = useI18n();
  const { buckets, lots, isError, error, refetch } = useExpiryBucketsQuery();
  const total = buckets ? BUCKETS.reduce((n, b) => n + buckets[b.key], 0) : 0;

  return (
    <Panel className="wc-expiry">
      <PanelHead
        title={t("dashboard.expCardTitle")}
        aside={buckets ? t("dashboard.expLotsWithStock", { n: formatCount(total) }) : undefined}
      />
      <div className="flex flex-col gap-3 p-[18px] max-[767.98px]:p-[14px]">
        {buckets && lots ? (
          <>
            <ul aria-label={t("dashboard.expTitle")} className="wc-exp-chips">
              {BUCKETS.map(({ key, label, chip, tone }) => (
                <li
                  key={key}
                  data-bucket={key}
                  data-tone={buckets[key] > 0 ? tone : "none"}
                  className="wc-exp-chip"
                  title={t(label)}
                >
                  <span className="qty text-[18px] font-semibold leading-none">{formatCount(buckets[key])}</span>
                  {t(chip) === t(label) ? (
                    <span className="text-[10.5px] leading-tight">{t(label)}</span>
                  ) : (
                    <span className="text-[10.5px] leading-tight">
                      <span aria-hidden>{t(chip)}</span>
                      <span className="sr-only">{t(label)}</span>
                    </span>
                  )}
                </li>
              ))}
            </ul>
            <LotsToActOn lots={lots} />
          </>
        ) : isError ? (
          <ErrorState error={error} onRetry={refetch} compact className="my-2" />
        ) : (
          <div className="flex flex-col gap-[10px] py-1" aria-hidden>
            <Skeleton className="h-[46px]" />
            <Skeleton className="h-[18px]" />
            <Skeleton className="h-[18px]" />
            <Skeleton className="h-[18px]" />
          </div>
        )}
      </div>
    </Panel>
  );
}

function LotsToActOn({ lots }: { lots: ExpiryLot[] }) {
  const { t, locale } = useI18n();
  if (lots.length === 0) {
    return <p className="text-[12px] text-[var(--muted)]">{t("dashboard.expNone")}</p>;
  }
  return (
    <section aria-labelledby="exp-act-first">
      <h3 id="exp-act-first" className="mb-1 text-[12px] font-medium text-[var(--muted)]">
        {t("dashboard.expActFirst")}
      </h3>
      <ul className="flex flex-col" aria-labelledby="exp-act-first">
        {lots.map((lot) => {
          const expired = lot.days_to_expiry !== null && lot.days_to_expiry < 0;
          const when = expired
            ? t("dashboard.expExpiredOn", { date: formatDisplayDate(lot.expiry_date, locale) })
            : lot.days_to_expiry === 0
              ? t("dashboard.expToday")
              : t("dashboard.expDaysLeft", { n: formatCount(lot.days_to_expiry ?? 0) });
          const name = lot.product_name ?? lot.sku ?? `#${lot.product_id}`;
          return (
            <li
              key={lot.batch_id}
              data-lot={lot.batch_id}
              className="flex items-center gap-[10px] border-b border-[var(--border)] py-2 last:border-b-0"
            >
              <i
                aria-hidden
                className="h-[7px] w-[7px] flex-none rounded-full"
                style={{ background: expired ? "var(--danger)" : "var(--warning)" }}
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <Link
                  href={expired ? "/reports/expired" : `/reports/near-expiry?days=${NEAR_EXPIRY_WINDOW_DAYS}`}
                  className="truncate text-[12.5px] font-semibold text-[var(--text)] hover:underline"
                >
                  {name}
                </Link>
                <span className={cn("truncate text-[11px]", expired ? "text-[var(--danger)]" : "text-[var(--muted)]")}>
                  {lot.lot_no ? `${lot.lot_no} · ` : ""}
                  {when}
                </span>
              </span>
              <span className="qty flex-none text-[12.5px] font-semibold">
                {formatQty(lot.quantity)}
                {lot.unit_name ? ` ${lot.unit_name}` : ""}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
