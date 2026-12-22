"use client";

import * as React from "react";
import Link from "next/link";

import { DataTable, type Column } from "@/components/ui/data-table";
import { Banner } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import type { VatRow, VatSide, WhtRow } from "@/lib/api/schemas/gl-reports";
import { formatDocDate, formatMoney } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useVatReport, useWhtReport } from "@/lib/query/gl-reports";
import { Words } from "../help";
import { sourceHref } from "../ledger-copy";
import type { Period } from "./report-params";
import { Amount, Figure, ReportFrame } from "./report-parts";

type TaxRow = VatRow | WhtRow;

/** "Voided" for a document of the same month; "voided later" for the row that takes back an earlier one. */
function VoidBadge({ row }: { row: TaxRow }) {
  const { t } = useI18n();
  return row.status === "ISSUED" ? null : (
    <StatusBadge tone="neutral" label={t(row.status === "VOID" ? "accountingPack.void" : "glReports.voidLater")} />
  );
}

function NumberLink({ row, type }: { row: TaxRow; type: string }) {
  const { t } = useI18n();
  return (
    <span className="flex flex-col items-start">
      <Link href={sourceHref(type, row.id, row.number) ?? "#"} className="mono whitespace-nowrap underline">
        {row.number}
      </Link>
      {"refers_to" in row && row.refers_to ? (
        <span className="text-[12px] font-normal text-[var(--muted)]">{t("glReports.refersTo", { n: row.refers_to })}</span>
      ) : null}
    </span>
  );
}

function Party({ row }: { row: TaxRow }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span>{row.party}</span>
      {row.tax_id ? (
        <span className="mono text-[12px] text-[var(--muted)]">
          {row.tax_id}
          {row.branch ? ` / ${row.branch}` : null}
        </span>
      ) : null}
    </span>
  );
}

/** Documents with a tax amount, one row each; cards on a phone. */
function TaxTable<Row extends TaxRow>({
  title,
  rows,
  type,
  party,
  tax,
  taxLabel,
  extra,
  empty,
}: {
  title: string;
  rows: Row[];
  type: (row: Row) => string;
  party: string;
  tax: (row: Row) => string;
  taxLabel: string;
  extra?: { header: string; cell: (row: Row) => React.ReactNode };
  empty: string;
}) {
  const { t, locale } = useI18n();
  const columns: Column<Row>[] = [
    {
      key: "date",
      header: t("posting.colDate"),
      cell: (row) => <span className="mono whitespace-nowrap text-[var(--muted)]">{formatDocDate(row.date, locale)}</span>,
    },
    {
      key: "number",
      header: t("invoices.colNumber"),
      cell: (row) => (
        <span className="flex flex-wrap items-center gap-2">
          <NumberLink row={row} type={type(row)} />
          <VoidBadge row={row} />
        </span>
      ),
    },
    ...(extra ? [{ key: "extra", ...extra }] : []),
    { key: "party", header: party, cell: (row) => <Party row={row} /> },
    { key: "base", header: t("glReports.beforeVat"), align: "right", cell: (row) => <Amount value={row.base} zero /> },
    { key: "tax", header: taxLabel, align: "right", cell: (row) => <Amount value={tax(row)} zero /> },
  ];
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-[14px] font-semibold">{title}</h2>
      <DataTable<Row>
        columns={columns}
        rows={rows}
        getRowKey={(row) => `${row.number}-${row.status}-${"document" in row ? row.document : ""}`}
        emptyMessage={empty}
        fitColumns
        renderCard={(row) => ({
          title: <NumberLink row={row} type={type(row)} />,
          badge: <VoidBadge row={row} />,
          meta: (
            <>
              <span>{formatDocDate(row.date, locale)}</span>
              <span className="min-w-0">{row.party}</span>
              <span className="ml-auto text-right">
                {t("glReports.beforeVat")} <Amount value={row.base} zero />
                <span className="block">
                  {taxLabel} <Amount value={tax(row)} zero className="font-semibold text-[var(--foreground)]" />
                </span>
              </span>
            </>
          ),
        })}
      />
    </section>
  );
}

/** Says when the VAT account does not hold what these documents add up to. */
function LedgerCheck({ side, name }: { side: VatSide; name: string }) {
  const { t } = useI18n();
  if (!side.in_ledger) return null;
  const { documents, other } = side.in_ledger;
  const differs = Number(documents) !== Number(side.total.vat);
  if (!differs && Number(other) === 0) return null;
  return (
    <Banner
      tone={differs ? "warning" : "info"}
      title={
        differs
          ? t("glReports.vatDiffers", { name, report: formatMoney(side.total.vat), ledger: formatMoney(documents) })
          : t("glReports.vatByHand", { name, amount: formatMoney(other) })
      }
    >
      {t(differs ? "glReports.vatDiffersBody" : "glReports.vatByHandBody")}
    </Banner>
  );
}

export function VatTab({ period }: { period: Period }) {
  const { t, locale } = useI18n();
  const query = useVatReport({ date_from: period.from, date_to: period.to });
  return (
    <ReportFrame query={query} about={t("glReports.aboutVat")}>
      {(data) => {
        const refund = Number(data.payable) < 0;
        return (
          <>
            <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <Figure label={t("glReports.salesVat")} help="salesVat">
                <Amount value={data.sales.total.vat} zero />
              </Figure>
              <Figure label={t("glReports.purchaseVat")} help="purchaseVat">
                <Amount value={data.purchases.total.vat} zero />
              </Figure>
              <Figure label={t(refund ? "glReports.vatRefund" : "glReports.vatPayable")} help="vatPayable" strong>
                <Amount value={data.payable.replace(/^-/, "")} zero />
              </Figure>
            </dl>
            <LedgerCheck side={data.sales} name={t("glReports.salesVat")} />
            <LedgerCheck side={data.purchases} name={t("glReports.purchaseVat")} />
            <TaxTable
              title={t("glReports.salesVat")}
              rows={data.sales.rows}
              type={(row) => row.kind}
              party={t("glReports.customer")}
              tax={(row) => row.vat}
              taxLabel={t("glReports.vat")}
              empty={t("glReports.noSalesVat")}
            />
            <TaxTable
              title={t("glReports.purchaseVat")}
              rows={data.purchases.rows}
              type={(row) => row.kind}
              party={t("glReports.supplier")}
              tax={(row) => row.vat}
              taxLabel={t("glReports.vat")}
              extra={{
                header: t("glReports.taxInvoice"),
                cell: (row) => (
                  <span className="flex flex-col">
                    <span className="mono">{row.tax_invoice_number}</span>
                    {row.tax_invoice_date ? (
                      <span className="text-[12px] text-[var(--muted)]">{formatDocDate(row.tax_invoice_date, locale)}</span>
                    ) : null}
                  </span>
                ),
              }}
              empty={t("glReports.noPurchaseVat")}
            />
            {data.not_claimable.count > 0 ? (
              <p className="text-[12.5px] text-[var(--muted)]">
                {t("glReports.notClaimable", { n: data.not_claimable.count, amount: formatMoney(data.not_claimable.vat) })}
              </p>
            ) : null}
            <p className="max-w-[80ch] text-[12px] text-[var(--muted)]">{t("glReports.voidNote")}</p>
          </>
        );
      }}
    </ReportFrame>
  );
}

const FORMS = ["PND3", "PND53", "UNKNOWN"] as const;

export function WhtTab({ period }: { period: Period }) {
  const { t } = useI18n();
  const query = useWhtReport({ date_from: period.from, date_to: period.to });
  const certificate = (row: WhtRow) => (
    <span className="flex flex-col">
      <span className="mono">{row.document}</span>
      {row.form ? <span className="text-[12px] text-[var(--muted)]">{t(`glReports.form_${row.form}`)}</span> : null}
      {row.certificate ? (
        <span className="text-[12px] text-[var(--muted)]">{t("glReports.certificate", { n: row.certificate })}</span>
      ) : null}
    </span>
  );
  return (
    <ReportFrame query={query} about={t("glReports.aboutWht")}>
      {(data) => (
        <>
          <Words terms={["wht"]} />
          <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {FORMS.filter((form) => form !== "UNKNOWN" || Number(data.paid.forms.UNKNOWN.wht) !== 0).map((form) => (
              <Figure key={form} label={t(`glReports.sum_${form}`)}>
                <Amount value={data.paid.forms[form].wht} zero />
              </Figure>
            ))}
            <Figure label={t("glReports.whtReceived")}>
              <Amount value={data.received.total.wht} zero />
            </Figure>
          </dl>
          <TaxTable
            title={t("glReports.whtPaid")}
            rows={data.paid.rows}
            type={() => "PAYMENT_VOUCHER"}
            party={t("glReports.supplier")}
            tax={(row) => row.wht}
            taxLabel={t("glReports.wht")}
            extra={{ header: t("glReports.paidFor"), cell: certificate }}
            empty={t("glReports.noWhtPaid")}
          />
          <TaxTable
            title={t("glReports.whtReceived")}
            rows={data.received.rows.map((row) => ({ ...row, form: null }))}
            type={() => "PAYMENT_RECEIPT"}
            party={t("glReports.customer")}
            tax={(row) => row.wht}
            taxLabel={t("glReports.wht")}
            extra={{ header: t("glReports.paidFor"), cell: certificate }}
            empty={t("glReports.noWhtReceived")}
          />
          <p className="max-w-[80ch] text-[12px] text-[var(--muted)]">{t("glReports.whtNote")}</p>
        </>
      )}
    </ReportFrame>
  );
}
