"use client";

import * as React from "react";
import Link from "next/link";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { toast } from "sonner";

import { DocLink } from "@/components/document-page/doc-trail";
import { Card as Section, Row } from "@/components/document-page/parts";
import { AlsoOn, SlipLine } from "@/components/documents/file-parts";
import { PaymentDialog, type BankReceipt } from "@/components/payments/receipt-form";
import { detailInputCls, Labelled } from "@/components/sales/order-details";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Drawer, DrawerContent, DrawerFooter } from "@/components/ui/drawer";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import { isApiError } from "@/lib/api/errors";
import { chatApp } from "@/lib/api/schemas/chat-orders";
import { NOTICE_TONE, type MoneyIn, type PaymentNoticeDetail } from "@/lib/api/schemas/payment-notices";
import { orderPaidInput } from "@/lib/api/schemas/sales";
import { businessToday, thaiDateHint } from "@/lib/business-date";
import { compareDecimals } from "@/lib/decimal";
import { formatBusinessDateTime, formatDocDate, formatMoney } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { slipUrl, useAnswerNotice, useNoticesChanged, usePaymentNotice, type NoticeAnswer } from "@/lib/query/payment-notices";
import { cn } from "@/lib/utils";

type Notice = { notice: PaymentNoticeDetail };
type Answer = (answer: NoticeAnswer, done: MessageKey) => Promise<boolean>;

const LINK = "mono text-[var(--accent)] underline-offset-2 hover:underline";
const REASON_MAX = 300;

/** Server messages from payment_notice_service.py and order_payment_service.py. */
const REFUSED: [RegExp, MessageKey][] = [
  [/already handled this payment notice$/, "paymentNotices.errHandled"],
  [/^This needs a receipt/, "paymentNotices.errNeedsReceipt"],
  [/already answers another payment notice$/, "paymentNotices.errReceiptTaken"],
  [/^The order is cancelled$/, "paymentNotices.errCancelled"],
];

/** What the customer said and sent. The picture is no proof: the bank is. */
function Told({ notice }: Notice) {
  const { t, locale } = useI18n();
  const picture = notice.content_type.startsWith("image/");
  const order = notice.sales_order;
  return (
    <Section title={t("paymentNotices.told")} action={<StatusBadge tone={NOTICE_TONE[notice.status]} label={t(`paymentNotices.st_${notice.status}`)} />}>
      <Row label={t("paymentNotices.colCustomer")}>{notice.customer_name ?? "—"}</Row>
      <Row label={t("paymentNotices.colFor")}>
        {order ? (
          <DocLink stop={{ kind: "SALES_ORDER", id: order.id }} className={LINK}>
            {order.number}
          </DocLink>
        ) : (
          notice.invoices.map((invoice) => (
            <DocLink key={invoice.id} stop={{ kind: "INVOICE", id: invoice.id }} className={cn(LINK, "ml-2")}>
              {invoice.number}
            </DocLink>
          ))
        )}
      </Row>
      <Row label={t("paymentNotices.saysPaid")}>
        <MoneyDisplay value={notice.amount} className="text-[15px] font-semibold" />
      </Row>
      <Row label={t("paymentNotices.saysDay")}>{formatDocDate(notice.paid_on, locale)}</Row>
      {notice.status === "WAITING" ? (
        <Row label={t("paymentNotices.left")}>
          <MoneyDisplay value={notice.left} />
          {compareDecimals(notice.amount, notice.left) === 0 ? null : <div className="text-[12px] text-[var(--warning)]">{t("paymentNotices.differs")}</div>}
        </Row>
      ) : null}
      <Row label={t("paymentNotices.colSent")}>{formatBusinessDateTime(notice.created_at, locale)}</Row>
      <a href={slipUrl(notice.id)} target="_blank" rel="noopener" className="my-2 flex flex-col gap-1 text-center text-[12px] text-[var(--accent)]">
        {picture ? (
          // the height is fixed, so what stands under it doesn't move when the picture arrives
          // eslint-disable-next-line @next/next/no-img-element
          <img src={slipUrl(notice.id)} alt={t("paymentNotices.slipAlt")} className="h-[400px] w-full rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface-sunken)] object-contain" />
        ) : null}
        {t("paymentNotices.openSlip")}
      </a>
      {notice.slip ? <SlipLine slip={notice.slip} /> : <p className="text-[12px] text-[var(--muted)]">{t("paymentNotices.noQr")}</p>}
      <AlsoOn slip={notice.slip !== null} documents={notice.also_on} />
    </Section>
  );
}

function MoneyRow({ money, action }: { money: MoneyIn; action?: React.ReactNode }) {
  const { locale } = useI18n();
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-[var(--border)] py-2 text-[13px] last:border-b-0">
      <span className="min-w-0 flex-1">
        <span className="tnum font-medium">
          {formatDocDate(money.day, locale)} {money.clock ?? ""}
        </span>
        <span className="block text-[12px] text-[var(--muted)] [overflow-wrap:anywhere]">
          {money.bank_account_name} · {money.description}
        </span>
      </span>
      <MoneyDisplay value={money.amount} className="font-semibold" />
      {action}
    </li>
  );
}

/** Money of the same amount in the bank. A receipt is made from one of these, never from the slip. */
function InTheBank({ notice, onUse }: Notice & { onUse?: (money: MoneyIn) => void }) {
  const t = useT();
  return (
    <Section title={t("paymentNotices.bankTitle")}>
      {notice.money_in.length ? (
        <>
          <p className="text-[12px] text-[var(--muted)]">{t("paymentNotices.bankFound")}</p>
          <ul>
            {notice.money_in.map((money, n) => (
              <MoneyRow
                key={money.id}
                money={money}
                action={
                  onUse ? (
                    <Button size="sm" variant={n === 0 ? "primary" : "secondary"} onClick={() => onUse(money)}>
                      {t("paymentNotices.makeReceipt")}
                    </Button>
                  ) : null
                }
              />
            ))}
          </ul>
        </>
      ) : (
        <p className="flex gap-2 py-1 text-[13px]">
          <TriangleAlert aria-hidden className="mt-[2px] h-4 w-4 flex-none text-[var(--warning)]" />
          <span>
            {t(onUse ? "paymentNotices.bankNone" : "paymentNotices.bankNoneOrder", { amount: formatMoney(notice.amount) })}{" "}
            <Link href="/bank" className="text-[var(--accent)] underline-offset-2 hover:underline">
              {t("paymentNotices.toBank")}
            </Link>
          </span>
        </p>
      )}
    </Section>
  );
}

function Receipts({ notice, busy, answer }: Notice & { busy: boolean; answer: Answer }) {
  const { t, locale } = useI18n();
  if (notice.receipts.length === 0) return null;
  return (
    <Section title={t("paymentNotices.receiptsTitle")}>
      <p className="text-[12px] text-[var(--muted)]">{t("paymentNotices.receiptsHint")}</p>
      <ul>
        {notice.receipts.map((receipt) => (
          <li key={receipt.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-[var(--border)] py-2 text-[13px] last:border-b-0">
            <span className="flex-1">
              <DocLink stop={{ kind: "PAYMENT_RECEIPT", id: receipt.id }} className={LINK}>
                {receipt.number}
              </DocLink>
              <span className="block text-[12px] text-[var(--muted)]">{formatDocDate(receipt.received_date, locale)}</span>
            </span>
            <MoneyDisplay value={receipt.amount} />
            <Button size="sm" disabled={busy} aria-label={t("paymentNotices.useReceiptNo", { number: receipt.number })} onClick={() => void answer({ action: "receipt", json: { payment_receipt_id: receipt.id } }, "paymentNotices.doneToast")}>
              {t("paymentNotices.useReceipt")}
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** The order has no invoice, so there is no receipt to make yet: it is marked as paid, by someone who saw the money. */
function MarkPaid({ notice, busy, answer }: Notice & { busy: boolean; answer: Answer }) {
  const { t, locale } = useI18n();
  const [amount, setAmount] = React.useState(notice.amount);
  const [day, setDay] = React.useState(notice.money_in[0]?.day ?? notice.paid_on);
  const [seen, setSeen] = React.useState(false);
  const input = orderPaidInput.safeParse({ amount, paid_on: day, method: "TRANSFER" });
  return (
    <Section title={t("paymentNotices.markTitle")}>
      <p className="pb-2 text-[12px] text-[var(--muted)]">{t("paymentNotices.markHint")}</p>
      <div className="grid gap-3 min-[560px]:grid-cols-2">
        <Labelled id="pn-amount" label={t("paymentNotices.cameIn")}>
          <input id="pn-amount" inputMode="decimal" className={cn(detailInputCls, "tabular-nums")} value={amount} onChange={(e) => setAmount(e.currentTarget.value)} />
        </Labelled>
        <Labelled id="pn-day" label={t("paymentNotices.cameOn")} hint={thaiDateHint(day, locale)}>
          <DateInput id="pn-day" className="[&_.wc-field]:h-11" value={day} max={businessToday()} onChange={setDay} />
        </Labelled>
      </div>
      <label className="flex min-h-11 items-center gap-2 text-[13px]">
        <input type="checkbox" className="h-4 w-4" checked={seen} onChange={(e) => setSeen(e.currentTarget.checked)} />
        {t("paymentNotices.seen")}
      </label>
      <div className="flex justify-end pb-2">
        <Button
          variant="primary"
          disabled={busy || !seen || !input.success}
          onClick={() => {
            if (input.success) void answer({ action: "paid", json: { amount: input.data.amount, paid_on: input.data.paid_on } }, "paymentNotices.markedToast");
          }}
        >
          {t("paymentNotices.mark")}
        </Button>
      </div>
    </Section>
  );
}

function Refuse({ notice, busy, answer, onClose }: Notice & { busy: boolean; answer: Answer; onClose: () => void }) {
  const t = useT();
  const [reason, setReason] = React.useState("");
  return (
    <DialogContent title={t("paymentNotices.refuseTitle")} description={notice.recipient === "LINKED" ? t("paymentNotices.refuseTold", { app: chatApp(notice.recipient_channel) }) : t("paymentNotices.refuseShown")}>
      <div className="flex flex-wrap gap-2">
        {(["reasonNone", "reasonAmount", "reasonPicture"] as const).map((key) => (
          <Button key={key} size="sm" onClick={() => setReason(t(`paymentNotices.${key}`))}>
            {t(`paymentNotices.${key}`)}
          </Button>
        ))}
      </div>
      <Labelled id="pn-reason" label={t("paymentNotices.reason")}>
        <textarea id="pn-reason" rows={3} maxLength={REASON_MAX} className={cn(detailInputCls, "h-auto py-2")} value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
      </Labelled>
      <div className="mt-2 flex flex-wrap justify-end gap-2">
        <DialogClose asChild>
          <Button variant="ghost">{t("finance.dismiss")}</Button>
        </DialogClose>
        <Button
          variant="danger"
          disabled={busy || !reason.trim()}
          onClick={async () => {
            if (await answer({ action: "refuse", json: { reason: reason.trim() } }, "paymentNotices.refusedToast")) onClose();
          }}
        >
          {t("paymentNotices.refuse")}
        </Button>
      </div>
    </DialogContent>
  );
}

function Handled({ notice }: Notice) {
  const { t, locale } = useI18n();
  return (
    <Section title={t("paymentNotices.outcome")}>
      {notice.receipt ? (
        <Row label={t("paymentNotices.receipt")}>
          <DocLink stop={{ kind: "PAYMENT_RECEIPT", id: notice.receipt.id }} className={LINK}>
            {notice.receipt.number}
          </DocLink>
        </Row>
      ) : (
        <Row label={t(notice.refuse_reason ? "paymentNotices.reason" : "paymentNotices.colStatus")}>{notice.refuse_reason ?? t("paymentNotices.marked")}</Row>
      )}
      <Row label={t("paymentNotices.handledBy")}>
        {notice.handled_by ?? "—"} · <span className="tnum">{notice.handled_at ? formatBusinessDateTime(notice.handled_at, locale) : "—"}</span>
      </Row>
    </Section>
  );
}

/** The slip at the left, what the bank says and what to do at the right: they are compared all the time. */
function Beside({ told, children }: { told: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid items-start gap-4 @min-[760px]:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      {told}
      <div className="flex min-w-0 flex-col gap-4">{children}</div>
    </div>
  );
}

function Body({ id }: { id: number }) {
  const t = useT();
  const { data: notice, error, refetch } = usePaymentNotice(id);
  const send = useAnswerNotice(id);
  const changed = useNoticesChanged();
  const [money, setMoney] = React.useState<BankReceipt | null>(null);
  const [paying, setPaying] = React.useState(false);
  const [refusing, setRefusing] = React.useState(false);
  if (error && !notice) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!notice) return <LoadingState />;

  const answer: Answer = async (what, done) => {
    try {
      await send.mutateAsync(what);
      toast.success(t(done));
      return true;
    } catch (failure) {
      const known = isApiError(failure) && REFUSED.find(([words]) => words.test(failure.message));
      toast.error(known ? t(known[1]) : isApiError(failure) ? failure.userMessage : t("common.somethingWrong"));
      return false;
    }
  };
  if (notice.status !== "WAITING")
    return (
      <Beside told={<Told notice={notice} />}>
        <Handled notice={notice} />
      </Beside>
    );

  const receipt = notice.makes === "RECEIPT";
  const invoiceIds = notice.bills.filter((b) => b.status === "ISSUED").map((b) => b.id);
  return (
    <>
      <Beside told={<Told notice={notice} />}>
        {notice.order_cancelled ? (
          <p role="status" className="rounded-[var(--r-md)] bg-[var(--warning-subtle)] px-3 py-2 text-[13px] text-[var(--warning)]">
            {t("paymentNotices.cancelledNote")}
          </p>
        ) : (
          <>
            <InTheBank
              notice={notice}
              onUse={
                receipt
                  ? (found) => {
                      setMoney({ money: { transactionId: found.id, day: found.day, amount: found.amount, description: found.description }, invoiceIds });
                      setPaying(true);
                    }
                  : undefined
              }
            />
            {receipt ? <Receipts notice={notice} busy={send.isPending} answer={answer} /> : <MarkPaid notice={notice} busy={send.isPending} answer={answer} />}
          </>
        )}
      </Beside>
      <DrawerFooter>
        <p className="flex min-w-[16rem] flex-1 items-start gap-2 text-[12px] text-[var(--muted)]">
          {notice.recipient === "LINKED" ? <CircleCheck aria-hidden className="mt-[1px] h-4 w-4 flex-none" /> : <TriangleAlert aria-hidden className="mt-[1px] h-4 w-4 flex-none" />}
          {t(`paymentNotices.tell_${notice.recipient}`, { app: chatApp(notice.recipient_channel) })}
        </p>
        <Button variant="danger" disabled={send.isPending} onClick={() => setRefusing(true)}>
          {t("paymentNotices.refuse")}
        </Button>
      </DrawerFooter>
      <Dialog open={refusing} onOpenChange={setRefusing}>
        <Refuse notice={notice} busy={send.isPending} answer={answer} onClose={() => setRefusing(false)} />
      </Dialog>
      {notice.customer_id ? (
        <PaymentDialog
          open={paying}
          onOpenChange={setPaying}
          preset={{ customerId: notice.customer_id, customerName: notice.customer_name, invoiceIds }}
          bank={money}
          notice={{ id: notice.id, reference: notice.slip?.reference ?? null }}
          onSaved={() => {
            setPaying(false);
            changed();
          }}
        />
      ) : null}
    </>
  );
}

/** One slip: what the customer says, what is in the bank, and what to make of it. */
export function PaymentNoticeDrawer({ id, open, onOpenChange }: { id: number | null; open: boolean; onOpenChange: (v: boolean) => void }) {
  const t = useT();
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent title={t("paymentNotices.drawerTitle", { id: id ?? "" })}>{id !== null ? <Body key={id} id={id} /> : null}</DrawerContent>
    </Drawer>
  );
}
