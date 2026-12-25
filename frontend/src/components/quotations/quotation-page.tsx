"use client";

import * as React from "react";
import { Ban, Pencil, RefreshCw, ThumbsDown, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { FinanceDocument, FinancePage, useAdminId, useGoTo, useLeave, useSteps, usualSteps, type StepWords } from "@/components/document-page/finance-page";
import { StepButtons, type MenuEntry, type StepAction } from "@/components/document-page/frame";
import { GoodsTable } from "@/components/document-page/goods-table";
import { linkedNumber } from "@/components/document-page/kinds";
import { Cards, Notes, Row, Section } from "@/components/document-page/parts";
import type { Step } from "@/components/document-page/status-line";
import { previewLabel, previewVersion } from "@/components/documents/doc-preview";
import { errorText } from "@/components/invoices/doc-parts";
import { UnitQuantity } from "@/components/orders/unit-quantity";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { Banner } from "@/components/ui/states";
import { quotationActions, type QuotationDetail } from "@/lib/api/schemas/quotations";
import { vatRegistered } from "@/lib/finance-vat";
import { formatDocDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import { useDeleteQuotationDraft, useQuotation, useQuotationAction } from "@/lib/query/quotations";
import { nextQuotationStep, type QuotationStep } from "./next-step";
import { QuotationFormDrawer } from "./quotation-form";
import { QuotationStatusBadge } from "./quotation-status";

const STEPS: readonly Step[] = [
  { key: "draft", statuses: ["DRAFT"], label: "status.DRAFT" },
  { key: "issued", statuses: ["ISSUED"], label: "status.ISSUED" },
  { key: "accepted", statuses: ["ACCEPTED"], label: "quotations.accept" },
  { key: "converted", statuses: ["CONVERTED"], label: "docPage.stepConverted" },
];

type Asked = "issue" | "void" | "delete" | "accept" | "reject" | "convert";
const WORDS: Record<Asked, StepWords> = {
  ...usualSteps("quotations"),
  accept: { title: "quotations.acceptTitle", body: "quotations.acceptBody", button: "quotations.accept", done: "quotations.acceptedToast" },
  reject: { title: "quotations.rejectTitle", body: "quotations.rejectBody", button: "quotations.reject", done: "quotations.rejectedToast", danger: true },
  convert: { title: "quotations.convertTitle", body: "quotations.convertBody", button: "quotations.convert", done: "quotations.convertedToast" },
};

/** `/quotations/{id}`: a quotation on one page. */
export function QuotationPage({ id }: { id: number }) {
  return (
    <FinanceDocument kind="QUOTATION" id={id} query={useQuotation(useAdminId(id))}>
      {(quotation) => <Loaded q={quotation} />}
    </FinanceDocument>
  );
}

function Loaded({ q }: { q: QuotationDetail }) {
  const { t, locale } = useI18n();
  const number = linkedNumber(t, { id: q.id, number: q.quotation_number });
  const stop = { kind: "QUOTATION", id: q.id, number } as const;
  const goTo = useGoTo();
  const leave = useLeave(stop);
  const action = useQuotationAction();
  const remove = useDeleteQuotationDraft();
  /** the draft in the form: this one, or the revision that was just made of it */
  const [draft, setDraft] = React.useState<QuotationDetail | null>(null);
  const [editing, setEditing] = React.useState(false);

  const { ask, question } = useSteps<Asked>({
    words: WORDS,
    failed: "quotations.actionFailed",
    reference: number,
    run: async (step, reason) => {
      if (step === "delete") {
        await remove.mutateAsync(q.id);
        return leave();
      }
      const done = await action.mutateAsync({ id: q.id, action: step, reason: step === "void" ? reason : undefined });
      return { number: done.quotation_number ?? "", order: done.sales_order_number ?? "" };
    },
  });
  const edit = (it: QuotationDetail) => {
    setDraft(it);
    setEditing(true);
  };
  const revise = () =>
    action.mutate(
      { id: q.id, action: "revise" },
      {
        onSuccess: (revision) => {
          toast.success(t("quotations.revisedToast"));
          edit(revision);
        },
        onError: (error) => toast.error(t("quotations.actionFailed"), { description: errorText(error, t("sales.somethingWrong")).message }),
      },
    );
  /** the form is done with: a new revision has a page of its own */
  const close = () => {
    setEditing(false);
    if (draft && draft.id !== q.id) goTo("QUOTATION", draft.id);
  };

  const allowed = quotationActions(q.status, q.is_expired);
  const next = nextQuotationStep(q);
  const order = q.sales_order_number ?? `#${q.sales_order_id}`;
  const actions: Record<QuotationStep, StepAction> = {
    issue: { label: t("quotations.issue"), run: () => ask("issue") },
    edit: { label: t("quotations.edit"), run: () => edit(q) },
    accept: { label: t("quotations.accept"), run: () => ask("accept") },
    reject: { label: t("quotations.reject"), run: () => ask("reject") },
    revise: { label: t("quotations.revise"), run: revise, busy: action.isPending },
    convert: { label: t("quotations.convert"), run: () => ask("convert") },
    openOrder: { label: t("docPage.goToDocument", { number: order }), stop: { kind: "SALES_ORDER", id: q.sales_order_id ?? 0 } },
    openRevision: { label: t("docPage.openRevision"), stop: { kind: "QUOTATION", id: q.revised_by_id ?? 0 } },
  };
  // what is not a button already
  const inMenu = (step: QuotationStep) => next.main !== step && next.other !== step;
  const menu: MenuEntry[] = [
    ...(allowed.edit && inMenu("edit") ? [{ label: t("quotations.edit"), icon: Pencil, onSelect: () => edit(q) }] : []),
    ...(allowed.reject && inMenu("reject") ? [{ label: t("quotations.reject"), icon: ThumbsDown, onSelect: () => ask("reject") }] : []),
    ...(allowed.revise && inMenu("revise") ? [{ label: t("quotations.revise"), icon: RefreshCw, onSelect: revise }] : []),
  ];
  const danger: MenuEntry[] = [
    ...(allowed.void ? [{ label: t("quotations.void"), icon: Ban, onSelect: () => ask("void"), danger: true }] : []),
    ...(allowed.remove ? [{ label: t("quotations.delete"), icon: Trash2, onSelect: () => ask("delete"), danger: true }] : []),
  ];

  const customer = q.customer_snapshot ?? {};
  const vatOn = vatRegistered(q.seller_snapshot, q.vat_amount);
  return (
    <>
      <FinancePage
        stop={stop}
        status={q.status}
        badge={<QuotationStatusBadge status={q.status} isExpired={q.is_expired} />}
        party={String(customer.name ?? q.customer_name ?? "—")}
        total={{ label: t(vatOn ? "docPage.totalWithVat" : "quotations.grandTotal"), value: <MoneyDisplay value={q.grand_total} /> }}
        docs={[
          {
            key: `qt-${q.id}`,
            label: previewLabel(t, "quotation", q.quotation_number),
            path: `/api/bff/quotations/${q.id}/pdf`,
            version: previewVersion(q.status, q.updated_at),
          },
        ]}
        banner={q.status === "VOID" && q.void_reason ? <Banner tone="info" title={t("quotations.voidedBecause", { reason: q.void_reason })} /> : null}
        steps={STEPS}
        next={t(next.text, { due: formatDocDate(q.valid_until, locale) })}
        buttons={<StepButtons next={next} actions={actions} />}
        menu={menu}
        danger={danger}
      >
        <GoodsTable
          title={t("quotations.lines")}
          quantity={t("docPage.colQuantity")}
          rows={q.items.map((item) => ({
            id: item.id,
            name: item.description,
            ordered: <UnitQuantity value={item.quantity} unit={item} />,
            price: <MoneyDisplay value={item.unit_price} />,
            total: <MoneyDisplay value={item.line_total} />,
          }))}
          foot={[
            ...(vatOn
              ? [
                  { label: t("quotations.subtotal"), value: <MoneyDisplay value={q.subtotal} /> },
                  { label: t("quotations.vat"), value: <MoneyDisplay value={q.vat_amount} /> },
                ]
              : []),
            { label: t("quotations.grandTotal"), value: <MoneyDisplay value={q.grand_total} /> },
          ]}
          note={vatOn ? undefined : t("quotations.notTaxInvoice")}
        />
        <Cards>
          <Section title={t("docPage.details")}>
            <Row label={t("quotations.issueDate")}>{formatDocDate(q.issue_date, locale)}</Row>
            <Row label={t("quotations.validUntil")}>{formatDocDate(q.valid_until, locale)}</Row>
            {customer.tax_id ? (
              <Row label={t("finance.taxId")}>
                <span className="mono">{String(customer.tax_id)}</span>
              </Row>
            ) : null}
          </Section>
          <Notes title={t("quotations.notes")} text={q.notes} />
        </Cards>
      </FinancePage>
      {question}
      <QuotationFormDrawer open={editing} onOpenChange={(open) => (open ? undefined : close())} draft={draft} onSaved={close} />
    </>
  );
}
