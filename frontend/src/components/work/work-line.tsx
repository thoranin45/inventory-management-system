"use client";

import * as React from "react";
import { Keyboard, ScanLine, Undo2 } from "lucide-react";

import { UnitQuantity } from "@/components/orders/unit-quantity";
import { ExpiryBadge } from "@/components/ui/expiry-badge";
import { QuantityDisplay } from "@/components/ui/quantity-display";
import { inBiggerUnit, type LineUnit } from "@/lib/api/schemas/units";
import { compareDecimals, type DecimalString } from "@/lib/decimal";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";

export interface WorkLineExpiry {
  days: number | null;
  iso: string | null;
  isExpired?: boolean;
}

/** done / required as a 0–100 bar width (visual only — the exact figures are the text) */
function barWidth(done: DecimalString, required: DecimalString): number {
  const d = Number(done);
  const r = Number(required);
  if (!Number.isFinite(d) || !Number.isFinite(r) || r <= 0) return 0;
  return Math.max(0, Math.min(100, (d / r) * 100));
}

const ACTION_CLS =
  "inline-flex h-11 flex-none items-center gap-1 rounded-[var(--r-sm)] border px-3 text-[13px] font-medium disabled:opacity-40 disabled:hover:border-[var(--border-strong)] disabled:hover:bg-transparent min-[1024px]:h-8 min-[1024px]:px-2 min-[1024px]:text-[12px]";
const IDLE_CLS = "border-[var(--border-strong)] hover:border-[var(--accent)] hover:bg-[var(--accent-subtle)]";

/**
 * One order line in a picking / packing console. Quantities are decimal
 * strings; completeness is an exact BigInt comparison, never a float.
 *
 * Phase 12C:
 *   [Scan +1] does NOT mutate — it targets this line so the next physical scan
 *   (hardware wedge, camera or typed) is attributed to it. One scan is still
 *   one backend round-trip; the backend response is the authority.
 *   [Enter quantity] opens the dialog that counts several units at once.
 *   [Undo] is a real backend `undo-pick` / `undo-pack`: of the last count when
 *   that was several units (a carton, a typed quantity), else of one unit.
 */
export const WorkLine = React.memo(function WorkLine({
  anchorId,
  name,
  sku,
  lotLabel,
  expiry,
  done,
  required,
  unit,
  verb,
  undoQuantity,
  onTargetScan,
  targetDisabledReason,
  targeted,
  onEnterQuantity,
  onUndo,
  undoDisabledReason,
  lastActivity,
  busy,
  flash,
}: {
  anchorId: string;
  name: string;
  sku: string;
  lotLabel?: string | null;
  expiry?: WorkLineExpiry | null;
  done: DecimalString;
  required: DecimalString;
  /** the unit the line was ordered in: "2 cartons" is said next to the pieces */
  unit?: LineUnit | null;
  /** what the next undo takes back; one piece when absent */
  undoQuantity?: DecimalString;
  /** "Picked" | "Packed" (already in the UI language) — used in copy */
  verb: string;
  /** target this line for the next scan (no mutation); absent: the product has no barcode to scan */
  onTargetScan?: () => void;
  targetDisabledReason?: string;
  targeted?: boolean;
  /** type how many instead of scanning each one */
  onEnterQuantity?: () => void;
  /** reverse the last count of several, or one unit, of confirmed progress on this line */
  onUndo?: () => void;
  undoDisabledReason?: string;
  /** short local activity note, e.g. "↶ Picked undone · now 1.000 / 2.000" */
  lastActivity?: React.ReactNode;
  busy?: boolean;
  flash?: "hit" | "miss" | null;
}) {
  const t = useT();
  const full = compareDecimals(done, required) >= 0;
  const none = compareDecimals(done, "0") <= 0;
  const targetDisabled = full || busy || !!targetDisabledReason;
  const undoDisabled = none || busy || !onUndo || !!undoDisabledReason;
  const v = verb.toLowerCase();

  return (
    <div
      id={anchorId}
      className={cn(
        "wc-work-line grid grid-cols-[1fr_auto] items-center gap-x-[14px] gap-y-2 rounded-[var(--r-md)] border bg-[var(--surface)] p-[13px_15px] max-[540px]:grid-cols-1",
        full
          ? "border-[color-mix(in_srgb,var(--success)_40%,transparent)]"
          : targeted
            ? "border-[var(--accent)] ring-1 ring-[var(--accent)]"
            : "border-[var(--border)]",
        flash === "hit" && "wc-line-hit",
        flash === "miss" && "wc-line-miss",
      )}
    >
      <div className="min-w-0">
        <div className="text-[14px] font-semibold">{name}</div>
        <div className="mt-[3px] flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--muted)]">
          <span className="mono">{sku}</span>
          {lotLabel ? (
            <span className="mono">{t("fulfil.lotLabel", { lot: lotLabel })}</span>
          ) : (
            <span className="text-[var(--faint)]">{t("task.trackNone")}</span>
          )}
          {expiry && (expiry.iso || expiry.days != null) ? <ExpiryBadge days={expiry.days} isoDate={expiry.iso} /> : null}
        </div>
        {inBiggerUnit(unit) ? (
          <div className="mt-[3px] text-[12px] font-medium">
            <UnitQuantity value={required} unit={unit} />
          </div>
        ) : null}
        <div aria-hidden className="mt-2 h-1 overflow-hidden rounded-[var(--r-full)] bg-[var(--surface-sunken)]">
          <div
            className={cn("h-full rounded-[var(--r-full)]", full ? "bg-[var(--success)]" : "bg-[var(--accent)]")}
            style={{ width: `${barWidth(done, required)}%` }}
          />
        </div>
        {targeted && !full ? <div className="mt-[5px] text-[12px] font-medium text-[var(--accent)]">{t("fulfil.waitingForScan")}</div> : null}
        {lastActivity ? <div className="mt-[5px] text-[12px] text-[var(--muted)]">{lastActivity}</div> : null}
      </div>

      <div className={cn("flex flex-wrap items-center justify-end gap-1 tabular-nums max-[540px]:justify-start", full && "text-[var(--success)]")}>
        <button
          type="button"
          aria-label={undoQuantity ? `${t("fulfil.undoUnits", { n: undoQuantity })}: ${name}` : t("fulfil.undoOne", { name })}
          onClick={onUndo}
          disabled={undoDisabled}
          title={undoDisabledReason || (none ? t("fulfil.nothingToUndo", { verb: v }) : undoQuantity ? t("fulfil.undoUnits", { n: undoQuantity }) : t("fulfil.undoOneUnit", { verb: v }))}
          className="grid h-11 w-11 flex-none place-items-center rounded-[var(--r-sm)] border border-[var(--border-strong)] hover:border-[var(--danger)] hover:bg-[var(--danger-subtle)] disabled:opacity-40 disabled:hover:border-[var(--border-strong)] disabled:hover:bg-transparent min-[1024px]:h-8 min-[1024px]:w-8"
        >
          <Undo2 aria-hidden className="h-[14px] w-[14px]" />
        </button>
        <span className="mx-1 min-w-[64px] text-center text-[15px] font-semibold">
          <QuantityDisplay value={done} />
          <span className="font-normal text-[var(--faint)]">
            {" / "}
            <QuantityDisplay value={required} />
          </span>
        </span>
        {onEnterQuantity ? (
          <button
            type="button"
            aria-label={t("fulfil.enterQuantityFor", { name })}
            onClick={onEnterQuantity}
            disabled={targetDisabled}
            title={targetDisabledReason || (full ? t("fulfil.lineComplete") : undefined)}
            className={cn(ACTION_CLS, IDLE_CLS)}
          >
            <Keyboard aria-hidden className="h-[14px] w-[14px]" />
            {t("fulfil.enterQuantity")}
          </button>
        ) : null}
        {onTargetScan ? (
          <button
            type="button"
            aria-label={t("fulfil.scanOne", { name })}
            onClick={onTargetScan}
            disabled={targetDisabled}
            title={targetDisabledReason || (full ? t("fulfil.lineComplete") : t("fulfil.targetLine"))}
            className={cn(
              ACTION_CLS,
              targeted && !full
                ? "border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--accent)]"
                : IDLE_CLS,
            )}
          >
            <ScanLine aria-hidden className="h-[14px] w-[14px]" />
            {t("fulfil.scanPlusOne")}
          </button>
        ) : null}
      </div>
    </div>
  );
});
