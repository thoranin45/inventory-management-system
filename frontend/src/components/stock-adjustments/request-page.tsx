"use client";

import { useRouter } from "next/navigation";
import { Ban, BookOpen } from "lucide-react";

import { SheetPage, useSteps, type StepWords } from "@/components/document-page/finance-page";
import { OpenDocument, StepButtons, type MenuEntry, type StepAction } from "@/components/document-page/frame";
import { Notes, Section, Sections } from "@/components/document-page/parts";
import type { Step } from "@/components/document-page/status-line";
import { AttachmentsSection } from "@/components/documents/attachments";
import { errorText } from "@/components/invoices/doc-parts";
import { useStatusLabel } from "@/components/orders/status-label";
import { useSession } from "@/components/session-provider";
import { LocalDate } from "@/components/ui/local-date";
import { QuantityChange, QuantityDisplay } from "@/components/ui/quantity-display";
import { Banner } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import { StockTriad } from "@/components/ui/stock-triad";
import { isApiError } from "@/lib/api/errors";
import { approveRejectErrorCopy, reasonLabel, type AdjustmentRequestDetail } from "@/lib/api/schemas/stock-adjustment-requests";
import { isAdmin } from "@/lib/auth/permissions";
import { compareDecimals, subtractDecimals } from "@/lib/decimal";
import { formatPlainDelta, formatPlainQty } from "@/lib/format";
import { useI18n } from "@/lib/i18n/client";
import {
  useApproveStockAdjustmentRequest,
  useCancelStockAdjustmentRequest,
  useRejectStockAdjustmentRequest,
  useStockAdjustmentRequest,
} from "@/lib/query/stock-adjustment-requests";
import { usePersistedIdempotencyKey } from "@/lib/workflow/persisted-key";
import { nextRequestStep, type RequestStep } from "./next-step";

const STEPS: readonly Step[] = [
  { key: "pending", statuses: ["PENDING"], label: "status.PENDING" },
  { key: "approved", statuses: ["APPROVED"], label: "status.APPROVED" },
];

const WORDS: Record<"approve" | "reject" | "cancel", StepWords> = {
  approve: { title: "adjust.approveTitle", body: "adjust.approveDescription", button: "adjust.approve", done: "adjust.approvedToast" },
  reject: {
    title: "adjust.rejectTitle",
    body: "adjust.rejectDescription",
    button: "adjust.reject",
    done: "adjust.rejectedToast",
    danger: true,
    reason: "adjust.rejectionReason",
  },
  cancel: { title: "adjust.cancelTitle", body: "adjust.cancelDescription", button: "adjust.cancelRequest", done: "adjust.cancelledToast", danger: true },
};

/** `/stock-adjustments/{id}`: a request to adjust stock on one page, for who sent it and for the admins. */
export function AdjustmentRequestPage({ id }: { id: number }) {
  const query = useStockAdjustmentRequest(id);
  return (
    <OpenDocument kind="STOCK_ADJUSTMENT" id={id} query={query}>
      {(request) => <Loaded request={request} onRefused={() => void query.refetch()} />}
    </OpenDocument>
  );
}

function Loaded({ request, onRefused }: { request: AdjustmentRequestDetail; onRefused: () => void }) {
  const { t, locale } = useI18n();
  const { user } = useSession();
  const router = useRouter();
  const { id, status, product, batch, observed_quantity: before, requested_quantity: after } = request;
  const number = request.reference_number ?? t("adjust.requestN", { id });
  const change = subtractDecimals(after, before, 3); // exact, never a float
  const direction = compareDecimals(change, "0");
  const now = request.current_balance?.on_hand;
  const stale = status === "PENDING" && now != null && compareDecimals(now, before) !== 0;
  const statusLabel = useStatusLabel();
  /** Why it was refused, in words; what has none of its own is told as the API says it. */
  const refusal = (message: string) => {
    const changed = /^Someone already changed this balance to ([\d.]+)\. /.exec(message);
    if (changed) return t("adjust.stale", { now: formatPlainQty(changed[1]), before: formatPlainQty(before) });
    const decided = /^This request was already decided: ([A-Z]+)/.exec(message);
    return decided ? t("adjust.alreadyDecided", { status: statusLabel(decided[1]) }) : approveRejectErrorCopy(message);
  };

  /**
   * One key for each request, kept in this tab: when the answer to an approval
   * was lost, pressing again (even after a reload) sends the same key, so the
   * stock never changes twice. It is spent once the request is decided.
   */
  const approvalKey = usePersistedIdempotencyKey(`adjreq-approve-key:${id}`, "adjreq-approve-");
  const approve = useApproveStockAdjustmentRequest();
  const reject = useRejectStockAdjustmentRequest();
  const cancel = useCancelStockAdjustmentRequest();
  const { ask, question } = useSteps({
    words: WORDS,
    failed: { approve: "adjust.approveFailed", reject: "adjust.rejectFailed", cancel: "adjust.cancelFailed" },
    reference: number,
    about: { product: product.product_name, before: formatPlainQty(before), after: formatPlainQty(after), change: formatPlainDelta(change) },
    explain: (error) => ({
      ...errorText(error, t("adjust.genericError")),
      ...(isApiError(error) ? { message: refusal(error.message) || error.userMessage } : null),
    }),
    run: async (step, reason) => {
      if (step === "reject") await reject.mutateAsync({ id, rejection_reason: reason });
      else if (step === "cancel") await cancel.mutateAsync({ id });
      else {
        try {
          await approve.mutateAsync({ id, idempotencyKey: approvalKey.key });
          approvalKey.clear();
        } catch (error) {
          if (isApiError(error) && error.status === 409) {
            onRefused(); // the stock changed, or somebody decided it first: show it as it is now
            // any other error keeps the key, for the same approval to be tried again
            if (/already decided/i.test(error.message)) approvalKey.clear();
          }
          throw error;
        }
      }
      return { ref: number };
    },
  });

  const next = nextRequestStep(status, { admin: isAdmin(user.role), own: user.id != null && user.id === request.requested_by.id, stale });
  const actions: Record<RequestStep, StepAction> = {
    approve: { label: t("adjust.approve"), run: () => ask("approve") },
    reject: { label: t("adjust.reject"), run: () => ask("reject") },
  };
  const menu: MenuEntry[] =
    status === "APPROVED" && request.reference_number
      ? [
          {
            label: t("docPage.viewMovements"),
            icon: BookOpen,
            onSelect: () => router.push(`/inventory/ledger?reference_number=${encodeURIComponent(request.reference_number!)}`),
          },
        ]
      : [];
  // only who sent it, or an admin, gets to see this page at all
  const danger: MenuEntry[] =
    status === "PENDING" ? [{ label: t("adjust.cancelRequest"), icon: Ban, onSelect: () => ask("cancel"), danger: true }] : [];

  return (
    <>
      <SheetPage
        stop={{ kind: "STOCK_ADJUSTMENT", id, number }}
        status={status}
        badge={<StatusBadge status={status} />}
        party={
          <>
            {product.product_name} <span className="mono text-[13px] font-normal text-[var(--muted)]">{product.sku}</span>
          </>
        }
        total={{
          label: t("adjust.observedToRequested"),
          value: (
            <>
              <QuantityChange before={before} after={after} plain />{" "}
              <span className={direction < 0 ? "text-[var(--danger)]" : direction > 0 ? "text-[var(--success)]" : "text-[var(--muted)]"}>
                (<QuantityDisplay value={change} signed plain />)
              </span>
            </>
          ),
        }}
        banner={
          request.rejection_reason ? (
            <Banner tone="info" title={t("docPage.refusedBecause", { reason: request.rejection_reason })} />
          ) : stale ? (
            <Banner tone="warning" title={t("adjust.stale", { now: formatPlainQty(now), before: formatPlainQty(before) })} />
          ) : null
        }
        steps={STEPS}
        next={t(next.text)}
        buttons={<StepButtons next={next} actions={actions} />}
        menu={menu}
        danger={danger}
        facts={[
          { label: t("adjust.reason"), value: reasonLabel(request.reason_code, locale) },
          { label: t("adjust.warehouseLocation"), value: `${request.warehouse.warehouse_name} · ${request.location.location_name ?? request.location.location_code}` },
          { label: t("adjust.lot"), value: batch ? <Lot batch={batch} /> : null },
          { label: t("adjust.requestedBy"), value: request.requested_by.username },
          { label: t("adjust.reviewedBy"), value: request.reviewed_by?.username },
        ]}
      >
        <Sections>
          {request.current_balance ? (
            <Section title={t("adjust.currentBalance")}>
              <StockTriad
                className="my-1"
                plain
                onHand={request.current_balance.on_hand}
                reserved={request.current_balance.reserved}
                available={request.current_balance.available}
              />
            </Section>
          ) : null}
          <Notes title={t("adjust.note")} text={request.notes} />
          <AttachmentsSection type="STOCK_ADJUSTMENT" id={id} status={status} card />
        </Sections>
      </SheetPage>
      {question}
    </>
  );
}

function Lot({ batch }: { batch: NonNullable<AdjustmentRequestDetail["batch"]> }) {
  const { t } = useI18n();
  return (
    <>
      <span className="mono">{batch.lot_no ?? t("receive.batchFallback", { id: batch.id })}</span>
      {batch.expiry_date ? (
        <span className="block text-[12px] font-normal text-[var(--muted)]">
          {t("adjust.exp")} <LocalDate iso={batch.expiry_date} isoInEnglish />
        </span>
      ) : null}
      {batch.is_expired ? (
        <span className="inline-block rounded-[var(--r-full)] bg-[var(--danger-subtle)] px-2 py-[1px] text-[12px] font-semibold text-[var(--danger)]">
          {t("adjust.expired")}
        </span>
      ) : null}
    </>
  );
}
