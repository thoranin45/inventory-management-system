"use client";

import * as React from "react";

import { BigUnitEntry } from "@/components/stock/big-unit-entry";
import { TypedQuantityField } from "@/components/stock/quantity-entry";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { QuantityDisplay } from "@/components/ui/quantity-display";
import { Select } from "@/components/ui/select";
import { plainNumber, type ProductUnit } from "@/lib/api/schemas/units";
import { compareDecimals, type DecimalString } from "@/lib/decimal";
import { useT } from "@/lib/i18n/client";
import { parseTypedQuantity } from "@/lib/workflow/quantity-entry";

/** One allocation of the line that still needs goods. */
export interface CountTarget {
  allocationId: number;
  /** the lot, or the "no lots" text */
  label: string;
  remaining: DecimalString;
}

/**
 * Type how many units were picked or packed instead of scanning each one. It
 * starts at everything that is left. The count is sent like a scan (one request,
 * one effect) and the history says that no barcode was checked.
 */
export function CountDialog({
  name,
  title,
  targets,
  units,
  base,
  unitId,
  onCount,
  onClose,
}: {
  name: string;
  title: string;
  targets: CountTarget[];
  /** the product's packs and cartons, and the unit its stock is counted in */
  units?: ProductUnit[];
  base?: string | null;
  /** the bigger unit the line was ordered in */
  unitId?: number | null;
  onCount: (allocationId: number, quantity: DecimalString) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [targetId, setTargetId] = React.useState(targets[0].allocationId);
  const target = targets.find((x) => x.allocationId === targetId) ?? targets[0];
  const [value, setValue] = React.useState(plainNumber(target.remaining));
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  const typed = parseTypedQuantity(value);
  const over = typed.status === "valid" && compareDecimals(typed.canonical, target.remaining) > 0;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={title}
        description={name}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          inputRef.current?.focus();
          inputRef.current?.select();
        }}
      >
        {targets.length > 1 ? (
          <label htmlFor="count-lot" className="flex flex-col gap-1 text-[12px] font-semibold text-[var(--muted)]">
            {t("fulfil.countLot")}
            <Select
              id="count-lot"
              value={String(target.allocationId)}
              onChange={(v) => {
                const next = targets.find((x) => String(x.allocationId) === v);
                if (!next) return;
                setTargetId(next.allocationId);
                setValue(plainNumber(next.remaining));
              }}
              options={targets.map((x) => ({ value: String(x.allocationId), label: x.label }))}
            />
          </label>
        ) : null}
        <TypedQuantityField
          id="count-quantity"
          label={base ? t("lineUnit.inUnit", { label: t("fulfil.countQuantity"), unit: base }) : t("fulfil.countQuantity")}
          value={value}
          onChange={setValue}
          inputRef={inputRef}
        />
        <BigUnitEntry id="count-quantity" units={units ?? []} base={base} preferred={unitId} value={value} onChange={setValue} />
        <p role={over ? "alert" : undefined} className={over ? "text-[12px] text-[var(--danger)]" : "text-[12px] text-[var(--muted)]"}>
          {t(over ? "fulfil.countOver" : "fulfil.countLeft")} <QuantityDisplay value={target.remaining} className="font-semibold" />
        </p>
        <div className="flex justify-end gap-2">
          <DialogClose asChild>
            <Button variant="ghost">{t("orders.cancel")}</Button>
          </DialogClose>
          <Button
            variant="primary"
            disabled={typed.status !== "valid" || over}
            onClick={() => {
              if (typed.status === "valid") onCount(target.allocationId, typed.canonical);
            }}
          >
            {t("fulfil.countConfirm")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
