"use client";

import * as React from "react";
import { CircleCheck, ImageUp } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bffUpload } from "@/lib/api/binary";
import { bffJson } from "@/lib/api/browser";
import { isApiError } from "@/lib/api/errors";
import { ATTACHMENT_ACCEPT, ATTACHMENT_MAX_MB } from "@/lib/api/schemas/attachments";
import { payEnvelope, slipReceivedEnvelope, type Pay } from "@/lib/api/schemas/shop";
import { businessToday } from "@/lib/business-date";
import { compareDecimals } from "@/lib/decimal";
import { formatMoney } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { cn } from "@/lib/utils";
import { BigButton, Card, CopyButton, Field, Notice, PayState, Top } from "./parts";

/** An order by its link, or bills of the signed-in customer: "order=42-…" or "bills=12,15". */
export type About = { order: string } | { bills: string };

/** What to tell the customer. Sending the same slip for the same thing again is safe: the shop keeps one. */
const REFUSED: [RegExp, MessageKey][] = [
  [/already has this slip/, "shop.errSlipUsed"],
  [/several slips/, "shop.errSlipMany"],
  [/payment date can't be in the future/, "shop.errPayDate"],
];
function problemOf(error: unknown): MessageKey {
  if (!isApiError(error)) return "shop.errSlipUnknown";
  const known = REFUSED.find(([words]) => words.test(error.message));
  if (known) return known[1];
  if (error.status === 413) return "shop.errSlipBig";
  if (error.kind === "validation") return "shop.errSlipFile";
  if (error.kind === "rate_limited") return "shop.errBusy";
  if (error.kind === "conflict" || error.kind === "not_found") return "shop.payGone";
  return "shop.errSlipUnknown";
}

const isAmount = (v: string) => /^\d{1,12}(\.\d{1,2})?$/.test(v) && compareDecimals(v, "0") > 0;

function SlipForm({ about, left, onSent }: { about: About; left: string; onSent: () => void }) {
  const t = useT();
  const today = businessToday();
  const [file, setFile] = React.useState<File | null>(null);
  const [amount, setAmount] = React.useState(left);
  const [day, setDay] = React.useState(today);
  const [checked, setChecked] = React.useState(false);
  const typed = amount.replace(/[,\s]/g, "");
  const missing = { file: !file, amount: !isAmount(typed), day: !/^\d{4}-\d{2}-\d{2}$/.test(day) || day > today };
  const tooBig = !!file && file.size > ATTACHMENT_MAX_MB * 1024 * 1024;
  const send = useMutation({
    retry: false,
    mutationFn: async () => {
      const form = new FormData();
      for (const [name, value] of Object.entries(about)) form.append(name, value);
      form.append("amount", typed);
      form.append("paid_on", day);
      form.append("file", file!, file!.name);
      return (await bffUpload("/api/public/shop/pay", form, slipReceivedEnvelope)).data;
    },
    onSuccess: onSent,
  });
  const invalid = (name: keyof typeof missing) => ({
    "aria-invalid": checked && missing[name],
    "aria-describedby": checked && missing[name] ? `pay-${name}-error` : undefined,
  });
  return (
    <Card label={t("shop.slipTitle")} heading>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setChecked(true);
          const first = (["file", "amount", "day"] as const).find((name) => missing[name]);
          if (first) document.getElementById(`pay-${first}`)?.focus();
          else if (!tooBig && !send.isPending) send.mutate();
        }}
      >
        <Field id="pay-file" label={t("shop.slipFile")} error={checked && missing.file && t("shop.slipNeeded")}>
          <label
            className={cn(
              "flex min-h-14 cursor-pointer items-center gap-3 rounded-[12px] border border-dashed bg-[var(--surface)] px-4 py-3 has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-[var(--focus)]",
              checked && missing.file ? "border-[var(--danger)]" : "border-[var(--border-strong)]",
            )}
          >
            <input
              id="pay-file"
              type="file"
              accept={ATTACHMENT_ACCEPT}
              {...invalid("file")}
              className="sr-only"
              onChange={(e) => {
                const chosen = e.target.files?.[0];
                if (!chosen) return; // closed without choosing: the one before stays
                send.reset();
                setFile(chosen);
              }}
            />
            <ImageUp aria-hidden className="h-6 w-6 flex-none text-[var(--accent)]" />
            <span className="min-w-0 flex-1 truncate">{file?.name ?? t("shop.slipChoose")}</span>
            {file ? <span className="flex-none font-semibold text-[var(--accent)]">{t("shop.slipChange")}</span> : null}
          </label>
        </Field>
        {tooBig ? <Notice tone="danger">{t("shop.errSlipBig")}</Notice> : null}
        <Field id="pay-amount" label={t("shop.slipAmount")} error={checked && missing.amount && t("shop.amountNeeded")}>
          <input id="pay-amount" inputMode="decimal" autoComplete="off" value={amount} {...invalid("amount")} onChange={(e) => setAmount(e.target.value)} className="tnum" />
        </Field>
        <Field id="pay-day" label={t("shop.slipDay")} error={checked && missing.day && t("shop.errPayDate")}>
          <input id="pay-day" type="date" max={today} value={day} {...invalid("day")} onChange={(e) => setDay(e.target.value)} />
        </Field>
        <p className="text-[14px] text-[var(--muted)]">{t("shop.slipNote")}</p>
        {send.isError ? <Notice tone="danger">{t(problemOf(send.error))}</Notice> : null}
        <BigButton type="submit" disabled={send.isPending}>
          {t(send.isPending ? "shop.sending" : "shop.slipSend")}
        </BigButton>
      </form>
    </Card>
  );
}

function HowToPay({ pay }: { pay: Pay }) {
  const t = useT();
  const { promptpay } = pay;
  return (
    <Card label={t("shop.pay")}>
      <p className="text-center text-[15px] text-[var(--muted)]">{pay.order_id ? `${t("shop.orderNo", { id: pay.order_id })} · ${pay.numbers.join(", ")}` : pay.numbers.join(", ")}</p>
      <p className="tnum text-center text-[26px] font-semibold leading-tight">{formatMoney(pay.left)}</p>
      <PayState {...pay} />
      {promptpay ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={promptpay.qr} alt={t("shop.qrAlt", { amount: formatMoney(pay.left) })} width={260} height={260} className="mx-auto [image-rendering:pixelated]" />
          <p className="text-center">{t("shop.qrHow")}</p>
          <div className="flex items-center justify-between gap-3 border-t border-[var(--border)] pt-3">
            <span>
              <span className="block text-[14px] text-[var(--muted)]">{t("shop.promptpay")}</span>
              <span className="mono block select-all text-[18px] font-semibold">{promptpay.id}</span>
            </span>
            <CopyButton text={promptpay.id.replace(/\D/g, "")} />
          </div>
          <p className="rounded-[12px] bg-[var(--accent-subtle)] p-3 text-[15px]">{promptpay.payee ? t("shop.checkPayee", { name: promptpay.payee }) : t("shop.checkPayeeNoName")}</p>
        </>
      ) : (
        <p>{t("shop.noPromptpay")}</p>
      )}
    </Card>
  );
}

/** Pay an order or bills: the QR with the amount in it, then the slip. A person at the shop checks it against the bank. */
export function PayView({ about, onBack }: { about: About; onBack: () => void }) {
  const t = useT();
  const client = useQueryClient();
  const [another, setAnother] = React.useState(false);
  const query = new URLSearchParams(about).toString();
  const { data, error, refetch } = useQuery({
    queryKey: ["shop", "pay", query],
    queryFn: async ({ signal }) => (await bffJson(`/api/public/shop/pay?${query}`, payEnvelope, { signal })).data,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const gone = isApiError(error) && [404, 409, 410].includes(error.status);
  const sent = () => {
    setAnother(false);
    for (const part of ["pay", "bills", "order", "mine"]) void client.invalidateQueries({ queryKey: ["shop", part] });
  };
  const big = "flex flex-1 flex-col items-center justify-center gap-4 text-center";

  let page: React.ReactNode;
  if (!data || gone)
    page = (
      <div className={big}>
        <p role={error ? "alert" : "status"}>{t(gone ? "shop.payGone" : error ? "shop.errPay" : "shop.loadingPay")}</p>
        {error && !gone ? <BigButton onClick={() => void refetch()}>{t("shop.tryAgain")}</BigButton> : null}
      </div>
    );
  else if (data.state === "PAID")
    page = (
      <div className={big} role="status">
        <CircleCheck aria-hidden className="h-16 w-16 text-[var(--primary)]" />
        <h2 className="text-[22px] font-semibold">{t("shop.payPaid")}</h2>
        <p>{data.numbers.join(", ")}</p>
      </div>
    );
  else if (data.state === "CHECKING" && !another)
    page = (
      <Card label={t("shop.pay")}>
        <div role="status" className="flex flex-col items-center gap-3 py-4 text-center">
          <CircleCheck aria-hidden className="h-14 w-14 text-[var(--primary)]" />
          <h2 className="text-[20px] font-semibold">{t("shop.slipGot")}</h2>
          <p>{t("shop.slipGotHint")}</p>
        </div>
        <BigButton quiet onClick={() => setAnother(true)}>
          {t("shop.payAgain")}
        </BigButton>
      </Card>
    );
  else
    page = (
      <>
        <HowToPay pay={data} />
        <SlipForm key={data.left} about={about} left={data.left} onSent={sent} />
      </>
    );
  return (
    <>
      <Top title={t("shop.pay")} onBack={onBack} />
      <main className="flex flex-1 flex-col gap-3 p-4">{page}</main>
    </>
  );
}
