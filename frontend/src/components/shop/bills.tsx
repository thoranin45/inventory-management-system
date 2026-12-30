"use client";

import * as React from "react";
import { FileText } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bffJson } from "@/lib/api/browser";
import { isApiError } from "@/lib/api/errors";
import { knowsPeople, myBillsEnvelope, type Bill, type Catalogue, type MyBills } from "@/lib/api/schemas/shop";
import { sumDecimals } from "@/lib/decimal";
import { formatMoney } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import { WaysIn } from "./my-orders";
import { BigButton, Card, Notice, PayState, Top, useOrderDate } from "./parts";

const BILLS_KEY = ["shop", "bills"];

/** The code the shop gives a customer once: it proves whose bills they are. */
function LinkCard() {
  const t = useT();
  const client = useQueryClient();
  const [code, setCode] = React.useState("");
  const link = useMutation({
    retry: false,
    mutationFn: async () => (await bffJson("/api/public/shop/bills/link", myBillsEnvelope, { method: "POST", json: { code } })).data,
    onSuccess: (data) => client.setQueryData(BILLS_KEY, data),
  });
  const wrong = isApiError(link.error) && link.error.kind === "validation";
  return (
    <Card label={t("shop.linkTitle")} heading>
      <p>{t("shop.linkWhy")}</p>
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (code.trim() && !link.isPending) link.mutate();
        }}
      >
        <label htmlFor="shop-code" className="font-semibold">
          {t("shop.linkCode")}
        </label>
        <input id="shop-code" value={code} maxLength={40} autoComplete="off" autoCapitalize="characters" placeholder="IMS-XXXX-XXXX" aria-invalid={wrong} onChange={(e) => setCode(e.target.value)} />
        {link.isError ? <Notice tone="danger">{t(wrong ? "shop.errCode" : isApiError(link.error) && link.error.kind === "rate_limited" ? "shop.errBusy" : "shop.errLink")}</Notice> : null}
        <BigButton type="submit" disabled={!code.trim() || link.isPending}>
          {t("shop.linkDo")}
        </BigButton>
      </form>
      <p className="text-[14px] text-[var(--muted)]">{t("shop.linkAsk")}</p>
    </Card>
  );
}

function BillRow({ bill, chosen, onChoose, onPay }: { bill: Bill; chosen: boolean; onChoose: () => void; onPay: () => void }) {
  const t = useT();
  const date = useOrderDate();
  const due = bill.due_date ? t(bill.overdue ? "shop.billOverdue" : "shop.billDue", { date: date(`${bill.due_date}T12:00:00+07:00`) }) : null;
  const waiting = bill.state === "CHECKING";
  return (
    <li className="flex flex-col gap-2 border-b border-[var(--border)] py-3 last:border-b-0">
      <label className="flex min-h-11 items-center gap-3">
        {waiting ? null : <input type="checkbox" checked={chosen} onChange={onChoose} className="!h-6 !min-h-0 !w-6 flex-none accent-[var(--primary)]" />}
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{bill.number}</span>
          {due ? <span className={bill.overdue ? "block text-[14px] text-[var(--danger)]" : "block text-[14px] text-[var(--muted)]"}>{due}</span> : null}
        </span>
        <span className="tnum flex-none font-semibold">{formatMoney(bill.left)}</span>
      </label>
      <PayState {...bill} />
      <div className="flex justify-between gap-3">
        <a href={`/api/public/shop/bills/${bill.id}`} target="_blank" rel="noopener" aria-label={t("shop.openBillNo", { number: bill.number })} className="flex min-h-11 items-center gap-2 font-semibold text-[var(--accent)]">
          <FileText aria-hidden className="h-5 w-5" />
          {t("shop.openBill")}
        </a>
        {waiting ? (
          <button type="button" aria-label={t("shop.payAgainNo", { number: bill.number })} onClick={onPay} className="min-h-11 font-semibold text-[var(--accent)]">
            {t("shop.payAgain")}
          </button>
        ) : null}
      </div>
    </li>
  );
}

function Owed({ data, onPay }: { data: MyBills; onPay: (about: { order: string } | { bills: number[] }) => void }) {
  const t = useT();
  const date = useOrderDate();
  const [picked, setPicked] = React.useState<number[]>([]);
  const { bills, orders } = data;
  // paid or handled meanwhile: no longer to choose
  const chosen = bills.filter((b) => picked.includes(b.id) && b.state === "DUE");
  // one transfer pays one customer, and an account can be linked to several
  const customers = [...new Map(bills.map((b) => [b.customer_id, b.customer_name]))];
  const choose = (bill: Bill) =>
    setPicked(chosen.includes(bill) ? chosen.filter((b) => b !== bill).map((b) => b.id) : [...chosen.filter((b) => b.customer_id === bill.customer_id).map((b) => b.id), bill.id]);
  return (
    <>
      <main className="flex flex-1 flex-col gap-3 p-4">
        {orders.length + bills.length === 0 ? (
          <p role="status" className="py-8 text-center text-[var(--muted)]">
            {t(data.linked ? "shop.nothingOwed" : "shop.noOrdersToPay")}
          </p>
        ) : null}
        {orders.map((order) => (
          <Card key={order.id} label={t("shop.orderNo", { id: order.id })}>
            <div className="flex justify-between gap-3">
              <span>
                <span className="block font-semibold">{t("shop.orderNo", { id: order.id })}</span>
                <span className="block text-[14px] text-[var(--muted)]">
                  {order.so_number} · {date(order.received_at)}
                </span>
              </span>
              <span className="tnum flex-none font-semibold">{formatMoney(order.left)}</span>
            </div>
            <PayState {...order} />
            <BigButton quiet={order.state === "CHECKING"} aria-label={t(order.state === "CHECKING" ? "shop.payAgainNo" : "shop.payNo", { number: `#${order.id}` })} onClick={() => onPay({ order: order.token })}>
              {t(order.state === "CHECKING" ? "shop.payAgain" : "shop.payThis")}
            </BigButton>
          </Card>
        ))}
        {customers.map(([id, name]) => {
          const own = bills.filter((b) => b.customer_id === id);
          return (
            <Card key={id} label={name} heading>
              <p className="flex justify-between gap-3">
                <span>{t("shop.owedAll")}</span>
                <span className="tnum font-semibold">{formatMoney(sumDecimals(own.map((b) => b.left), 2))}</span>
              </p>
              <ul className="border-t border-[var(--border)]">
                {own.map((bill) => (
                  <BillRow key={bill.id} bill={bill} chosen={chosen.includes(bill)} onChoose={() => choose(bill)} onPay={() => onPay({ bills: [bill.id] })} />
                ))}
              </ul>
            </Card>
          );
        })}
        {data.linked ? null : <LinkCard />}
      </main>
      {chosen.length ? (
        <div className="wc-shop-bottom">
          <BigButton className="justify-between" onClick={() => onPay({ bills: chosen.map((b) => b.id) })}>
            <span>{t("shop.payChosen", { n: chosen.length })}</span>
            <span className="tnum">{formatMoney(sumDecimals(chosen.map((b) => b.left), 2))}</span>
          </BigButton>
        </div>
      ) : null}
    </>
  );
}

/** What the account that opened the page has to pay: its confirmed orders, and the bills of the customer it is linked to. */
export function BillsView({ catalogue, onBack, onPay }: { catalogue: Catalogue; onBack: () => void; onPay: (about: { order: string } | { bills: number[] }) => void }) {
  const t = useT();
  const { data, isError, refetch } = useQuery({
    queryKey: BILLS_KEY,
    enabled: knowsPeople(catalogue),
    queryFn: async ({ signal }) => (await bffJson("/api/public/shop/bills", myBillsEnvelope, { signal })).data,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const alone = "flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center";
  return (
    <>
      <Top title={t("shop.bills")} onBack={onBack} />
      {!knowsPeople(catalogue) ? (
        <main className={alone}>
          <p>{t("shop.billsAsk")}</p>
        </main>
      ) : data?.signed_in ? (
        <Owed data={data} onPay={onPay} />
      ) : (
        <main className={alone}>
          {data ? (
            <>
              <p>{t("shop.billsSignIn")}</p>
              <WaysIn catalogue={catalogue} view="bills" />
            </>
          ) : (
            <>
              <p role={isError ? "alert" : "status"}>{t(isError ? "shop.errBills" : "shop.loadingBills")}</p>
              {isError ? <BigButton onClick={() => void refetch()}>{t("shop.tryAgain")}</BigButton> : null}
            </>
          )}
        </main>
      )}
    </>
  );
}
