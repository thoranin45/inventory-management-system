"use client";

import * as React from "react";
import { toast } from "sonner";

import { CloseForm } from "@/components/counter/shift-dialog";
import { Card, Row } from "@/components/document-page/parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { formatBusinessDateTime, formatMoney } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { useShift } from "@/lib/query/counter-sales";
import { drawerRows, otherRows, type ShiftRow } from "@/lib/shift-figures";
import { ShiftStatus } from "./shift-status";

const Rows = ({ rows }: { rows: ShiftRow[] }) =>
  rows.map((row) => (
    <Row key={row.label} label={row.label}>
      <span className={row.strong ? "font-semibold" : undefined}>
        {row.minus ? "−" : ""}
        <MoneyDisplay value={row.value} />
      </span>
    </Row>
  ));

function Detail({ id }: { id: number }) {
  const { t, locale } = useI18n();
  const query = useShift(id);
  const [closing, setClosing] = React.useState(false);
  if (query.isLoading) return <LoadingState label={t("counterShifts.loading")} />;
  if (query.isError || !query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const s = query.data;
  const when = (iso: string) => formatBusinessDateTime(iso, locale);
  return (
    <div className="wc-detail flex flex-col gap-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[16px] font-semibold">{s.username}</div>
          <div className="tnum text-[13px] text-[var(--muted)]">
            {when(s.opened_at)} – {s.closed_at ? when(s.closed_at) : t("counterShifts.stillOpen")}
          </div>
        </div>
        <ShiftStatus shift={s} />
      </div>
      {s.closed_at === null ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => setClosing(true)}>{t("counterShifts.closeFor")}</Button>
          <span className="text-[12px] text-[var(--muted)]">{t("counterShifts.closeForBody")}</span>
        </div>
      ) : null}
      <Card title={t("counter.drawer")}>
        <Rows rows={drawerRows(t, s)} />
      </Card>
      <Card title={t("counter.rest")}>
        <Rows rows={otherRows(t, s)} />
        {s.voided_count ? <Row label={t("counter.figVoided")}>{s.voided_count}</Row> : null}
        {s.closed_by ? <Row label={t("counterShifts.closedBy")}>{s.closed_by}</Row> : null}
        {s.note ? <Row label={t("counterShifts.noteTitle")}>{s.note}</Row> : null}
      </Card>
      {s.cash_moves.length ? (
        <Card title={t("counterShifts.moves")}>
          {s.cash_moves.map((move) => (
            <Row key={move.id} label={when(move.created_at)}>
              {move.reason} <span className="tnum ml-2 font-semibold">{formatMoney(move.amount)}</span>
            </Row>
          ))}
        </Card>
      ) : null}
      {s.refunds.length ? (
        /* long lines: the full width, below the two columns */
        <div>
          <Card title={t("counterShifts.refunds")}>
            {s.refunds.map((r) => (
              <div key={r.id} className="flex items-baseline justify-between gap-4 py-[5px] text-[13px]">
                <div className="min-w-0">
                  <span className="tnum block">{t("counterShifts.refundLine", { number: r.number, receipt: r.receipt_number })}</span>
                  <span className="tnum block text-[12px] text-[var(--muted)]">
                    {when(r.refunded_at)} · {t(r.method === "CASH" ? "counter.refundCash" : "counter.refundTransfer")} · {t("counterShifts.approvedBy", { who: r.approved_by })}
                  </span>
                </div>
                <MoneyDisplay value={r.amount} className="flex-none font-semibold" />
              </div>
            ))}
          </Card>
        </div>
      ) : null}
      <Dialog open={closing} onOpenChange={setClosing}>
        <DialogContent title={t("counterShifts.closeFor")} description={t("counterShifts.closeForBody")} className="w-[min(36rem,94vw)] text-[14px]">
          <CloseForm
            shiftId={s.id}
            onClosed={(closed) => {
              setClosing(false);
              toast.success(t("counterShifts.closedToast", { who: closed.username }));
            }}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function ShiftDrawer({ id, open, onOpenChange }: { id: number | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent size="medium" title={t("counterShifts.detail")}>{id === null ? null : <Detail key={id} id={id} />}</DrawerContent>
    </Drawer>
  );
}
