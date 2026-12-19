"use client";

import * as React from "react";

import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { isApiError } from "@/lib/api/errors";
import { useT } from "@/lib/i18n/client";
import { formMessageText } from "@/lib/master-data-copy";
import { usePromptPayCheck } from "@/lib/query/company-profile";
import { cleanPromptPayId, cleanTaxId, isValidPromptPayId, isValidThaiTaxId } from "@/lib/thai-tax-id";

/**
 * I3: the company's PromptPay id. Issued invoices and billing notes print a
 * payment QR for it with the balance still due. After saving, an admin gets a
 * 1-baht QR to scan with a banking app: the app shows whose account it is.
 */

const QUIET = 4;

/** A QR drawn from rows of "0"/"1" (dark = "1"), with the standard 4-module white border. */
export function QrSvg({ modules, size, label }: { modules: string[]; size: number; label: string }) {
  const n = modules.length + 2 * QUIET;
  let d = "";
  modules.forEach((row, r) => {
    for (let c = 0; c < row.length; ) {
      if (row[c] !== "1") {
        c += 1;
        continue;
      }
      const start = c;
      while (c < row.length && row[c] === "1") c += 1;
      d += `M${start + QUIET} ${r + QUIET}h${c - start}v1h-${c - start}z`;
    }
  });
  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`0 0 ${n} ${n}`}
      shapeRendering="crispEdges"
      data-testid="promptpay-check-qr"
    >
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

function CheckBox({ savedId, typedId }: { savedId: string | null; typedId: string | null }) {
  const t = useT();
  const unsaved = (typedId ?? "") !== (savedId ?? "");
  const check = usePromptPayCheck(savedId, !unsaved);
  if (!savedId && !typedId) return null;
  return (
    <figure className="flex w-full max-w-[300px] flex-none flex-col gap-2" data-testid="promptpay-check">
      <figcaption className="text-[11px] font-semibold text-[var(--faint)]">{t("finance.promptPayCheckTitle")}</figcaption>
      {unsaved ? (
        <p className="text-[12px] text-[var(--muted)]">{t("finance.promptPayCheckSaveFirst")}</p>
      ) : check.data ? (
        <div className="flex flex-col gap-2">
          <span className="w-fit rounded-[var(--r-sm)] border border-[var(--border)] bg-white p-1">
            <QrSvg modules={check.data.modules} size={148} label={t("finance.promptPayCheckAlt")} />
          </span>
          <p className="text-[12px] text-[var(--foreground)]">{t("finance.promptPayCheckHow")}</p>
          {check.data.payee ? (
            <p className="text-[12px] font-semibold">{t("finance.promptPayCheckPayee", { name: check.data.payee })}</p>
          ) : null}
          <p className="tnum text-[11px] text-[var(--faint)]">
            {t("finance.promptPayCheckId", { id: check.data.promptpay_id_display })}
          </p>
        </div>
      ) : check.isError ? (
        <p role="alert" className="text-[12px] text-[var(--danger)]">
          {isApiError(check.error) ? check.error.userMessage : t("common.somethingWrong")}
        </p>
      ) : null}
    </figure>
  );
}

export function PromptPayPanel({
  value,
  onChange,
  error,
  savedId,
  taxId,
  canEdit,
  inputClassName,
}: {
  value: string;
  onChange: (next: string) => void;
  error?: string;
  savedId: string | null;
  taxId: string;
  canEdit: boolean;
  inputClassName: string;
}) {
  const t = useT();
  const typed = cleanPromptPayId(value);
  const companyTaxId = cleanTaxId(taxId);
  const valid = typed !== null && isValidPromptPayId(typed);
  const warning = !valid
    ? null
    : typed.length === 10
      ? t("finance.promptPayMobile")
      : companyTaxId && isValidThaiTaxId(companyTaxId) && companyTaxId !== typed
        ? t("finance.promptPayNotTaxId")
        : null;
  return (
    <Panel>
      <PanelHead title={t("finance.promptPaySection")} />
      <PanelBody className="flex flex-col gap-4 md:flex-row md:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <p className="text-[12px] text-[var(--muted)]">{t("finance.promptPayIntro")}</p>
          <label className="flex max-w-[360px] flex-col gap-1" htmlFor="company-promptpay_id">
            <span className="text-[12px] font-semibold text-[var(--muted)]">{t("finance.promptPayId")}</span>
            <input
              id="company-promptpay_id"
              inputMode="numeric"
              autoComplete="off"
              className={inputClassName}
              disabled={!canEdit}
              value={value}
              onChange={(e) => onChange(e.currentTarget.value)}
            />
            {error ? (
              <span className="text-[11px] text-[var(--danger)]">{formMessageText(t, error)}</span>
            ) : (
              <span className="text-[11px] text-[var(--faint)]">{t("finance.promptPayHint")}</span>
            )}
          </label>
          {warning && !error ? (
            <p
              role="status"
              className="rounded-[var(--r-sm)] bg-[var(--warning-subtle)] px-3 py-2 text-[12px] text-[var(--foreground)]"
              data-testid="promptpay-warning"
            >
              {warning}
            </p>
          ) : null}
        </div>
        {canEdit ? <CheckBox savedId={savedId} typedId={valid ? typed : value.trim() ? value : null} /> : null}
      </PanelBody>
    </Panel>
  );
}
