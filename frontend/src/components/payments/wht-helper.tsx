"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { compareDecimals, isDecimalString, multiplyDecimals, roundHalfUp, shareOf, subtractDecimals, sumDecimals } from "@/lib/decimal";
import { formatMoney } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";

/** The everyday withholding rates. Another rate is typed in the field as before. */
export const WHT_RATES: readonly { percent: string; label: MessageKey }[] = [
  { percent: "1", label: "payments.whtTransport" },
  { percent: "2", label: "payments.whtAdvertising" },
  { percent: "3", label: "payments.whtServices" },
  { percent: "5", label: "payments.whtRent" },
];

/** The invoice or supplier bill a line pays. */
export interface WhtDocument {
  balance: string;
  vat_amount: string;
  grand_total: string;
}

export interface Withholding {
  /** What the tax is worked out from: the part of the payment before VAT. */
  base: string;
  wht: string;
  /** The money that changes hands. */
  amount: string;
}

/**
 * Splits what a line settles into tax and money. The tax is a percentage of the
 * amount before VAT, so a part payment (or a credited invoice) counts its share
 * of the document's amount before VAT.
 */
export function withhold(settled: string, doc: WhtDocument, percent: string): Withholding {
  const base = shareOf(settled, subtractDecimals(doc.grand_total, doc.vat_amount, 2), doc.grand_total);
  const wht = roundHalfUp(multiplyDecimals(multiplyDecimals(base, percent), "0.01"), 2);
  return { base, wht, amount: subtractDecimals(settled, wht, 2) };
}

/** X3: works out the withholding tax of one line and takes it off the money, so nobody needs a calculator. */
export function WhtHelper({ doc, amount, wht, onApply }: {
  doc: WhtDocument;
  /** What is typed on the line now ("0" when empty or not a number). */
  amount: string;
  wht: string;
  onApply: (values: { amount: string; wht: string }) => void;
}) {
  const t = useT();
  const id = React.useId();
  const [picked, setPicked] = React.useState<string | null>(null);
  const typed = sumDecimals([amount, wht], 2);
  // what the line settles stays the same whichever rate is picked
  const settled = isDecimalString(typed) && compareDecimals(typed, "0") > 0 ? typed : doc.balance;
  const result = picked ? withhold(settled, doc, picked) : null;
  // the note goes away when someone types another amount
  const current = result && compareDecimals(result.wht, wht) === 0 && compareDecimals(result.amount, amount) === 0;
  const none = compareDecimals(wht, "0") === 0;

  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-1">
      <span id={id} className="text-[12px] text-[var(--muted)]">{t("payments.whtWorkOut")}</span>
      <div className="flex flex-wrap gap-[6px]">
        {WHT_RATES.map(({ percent, label }) => (
          <Button
            key={percent}
            size="sm"
            variant="secondary"
            aria-pressed={current === true && picked === percent}
            onClick={() => {
              const next = withhold(settled, doc, percent);
              setPicked(percent);
              onApply({ amount: next.amount, wht: next.wht });
            }}
          >
            {t(label)}
          </Button>
        ))}
        {none ? null : (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setPicked(null);
              onApply({ amount: settled, wht: "" });
            }}
          >
            {t("payments.whtNone")}
          </Button>
        )}
      </div>
      <span role="status" className="text-[12px] text-[var(--muted)]">
        {current ? t("payments.whtBase", { percent: picked ?? "", base: formatMoney(result.base) }) : null}
      </span>
    </div>
  );
}
