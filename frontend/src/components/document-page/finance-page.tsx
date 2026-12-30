"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Mail, MessageCircle } from "lucide-react";
import { toast } from "sonner";

import { DocPreview, OnPage, type PreviewDoc } from "@/components/documents/doc-preview";
import { EmailDocument } from "@/components/integrations/document-email";
import { LineDocument } from "@/components/integrations/line-document";
import { ConfirmAction, errorText } from "@/components/invoices/doc-parts";
import { useSession } from "@/components/session-provider";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/states";
import type { HistoryEvent, DocKind } from "@/lib/api/schemas/document-trail";
import { canEmail, canSendLine, type LineKind } from "@/lib/api/schemas/integrations";
import { isAdmin } from "@/lib/auth/permissions";
import { documentHref, followTrail, listPath, useDocTrail, type TrailStop } from "@/lib/doc-trail";
import { formatBusinessDateTime } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import type { MessageKey, MessageVars } from "@/lib/i18n/translate";
import { useDocumentTrail } from "@/lib/query/document-trail";
import { DocumentPage, OpenDocument, StatusCard, type MenuEntry } from "./frame";
import { DocumentHistory } from "./history";
import { KIND_LABEL } from "./kinds";
import { LinkedDocuments } from "./linked-documents";
import { Facts, type Fact } from "./parts";
import type { Step } from "./status-line";

/** The documents of the office: only an admin opens them. */
export type FinanceKind = Exclude<DocKind, "SALES_ORDER" | "PURCHASE_ORDER" | "TRANSFER" | "STOCK_ADJUSTMENT">;

/** For everybody else the page says so. `useAdminId` then asks the server for nothing. */
export function FinanceDocument<T>({ kind, ...open }: { kind: FinanceKind } & Omit<React.ComponentProps<typeof OpenDocument<T>>, "kind">) {
  const t = useT();
  const { user } = useSession();
  if (isAdmin(user.role)) return <OpenDocument kind={kind} {...open} />;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t(KIND_LABEL[kind])} />
      <EmptyState title={t("invoices.adminsOnlyTitle")} message={t("docPage.adminsOnly")} />
    </div>
  );
}

export function useAdminId(id: number): number | null {
  const { user } = useSession();
  return isAdmin(user.role) ? id : null;
}

/** What settles an invoice or a bill, so that its last step can say who did it and when. */
const SETTLES = ["CREATE_RECEIPT", "ISSUE_ADJUSTMENT_NOTE", "CREATE_PAYMENT_VOUCHER"];

/** `PAID` is not a status that is kept: it follows from the documents, and so does its place in the history. */
function withPaid(history: readonly HistoryEvent[]): readonly HistoryEvent[] {
  const last = history.find((e) => e.document !== null && SETTLES.includes(e.action));
  return last ? [{ ...last, document: null, from_status: null, to_status: "PAID" }, ...history] : history;
}

/** Papers of ours that can be sent to whoever they are for. A supplier's bill came from them. */
const PAPER: Partial<Record<DocKind, LineKind | "payment_voucher">> = {
  QUOTATION: "quotation",
  INVOICE: "invoice",
  ADJUSTMENT_NOTE: "adjustment_note",
  BILLING_NOTE: "billing_note",
  PAYMENT_RECEIPT: "payment_receipt",
  PAYMENT_VOUCHER: "payment_voucher",
};

/** The page of a document: its paper, the ways to send it, its steps and its history are the same for all. */
export function SheetPage({
  stop,
  status,
  badge,
  party,
  total,
  docs = [],
  places,
  banner,
  steps,
  at = status,
  next,
  buttons,
  menu = [],
  danger = [],
  facts = [],
  children,
}: {
  stop: TrailStop;
  status: string;
  badge: React.ReactNode;
  party: React.ReactNode;
  total: { label: string; value: React.ReactNode };
  /** the paper of it; none when it came on somebody else's */
  docs?: PreviewDoc[];
  /** where work on it goes on, listed with the documents it belongs with */
  places?: React.ReactNode;
  banner?: React.ReactNode;
  /** none: it is made in one go, and the page says who made it and when instead */
  steps?: readonly Step[];
  /** the step it is at, when that is more than its status */
  at?: string;
  /** what to do now, in one sentence */
  next: string;
  buttons?: React.ReactNode;
  menu?: MenuEntry[];
  /** last in the menu */
  danger?: MenuEntry[];
  facts?: readonly Fact[];
  children: React.ReactNode;
}) {
  const { t, locale } = useI18n();
  const { kind, id } = stop;
  const trail = useDocumentTrail(kind, id);
  const history = trail.data?.history ?? [];
  const [sending, setSending] = React.useState<"email" | "line" | null>(null);
  const paper = PAPER[kind];
  const made = history.findLast((e) => e.document === null);

  const entries: MenuEntry[] = [
    ...menu,
    ...(paper && canEmail(paper, status) ? [{ label: t("integrations.emailButton"), icon: Mail, onSelect: () => setSending("email") }] : []),
    ...(paper && canSendLine(paper, status) ? [{ label: t("integrations.lineButton"), icon: MessageCircle, onSelect: () => setSending("line") }] : []),
    ...danger,
  ];
  return (
    <OnPage>
      <DocumentPage
        stop={stop}
        kindLabel={t(KIND_LABEL[kind])}
        badge={badge}
        party={party}
        total={total}
        linked={<LinkedDocuments links={trail.data?.links ?? []}>{places}</LinkedDocuments>}
        banner={banner}
        status={
          <StatusCard
            kind={kind}
            steps={steps}
            status={at}
            history={at === "PAID" ? withPaid(history) : history}
            label={t("docPage.documentStatus")}
            caption={steps ? undefined : made ? `${made.username} · ${formatBusinessDateTime(made.at, locale)}` : " "}
            next={next}
            paper={<DocPreview docs={docs} className="h-10" />}
            buttons={buttons}
            menu={entries}
          />
        }
        facts={<Facts label={t("docPage.details")} facts={facts} />}
        history={<DocumentHistory kind={kind} id={id} />}
      >
        {children}
      </DocumentPage>
      {paper ? (
        <>
          <EmailDocument kind={paper} docId={id} open={sending === "email"} onOpenChange={(open) => setSending(open ? "email" : null)} />
          {paper === "payment_voucher" ? null : (
            <LineDocument kind={paper} docId={id} open={sending === "line"} onOpenChange={(open) => setSending(open ? "line" : null)} />
          )}
        </>
      ) : null}
    </OnPage>
  );
}

/** From one document to another: what is opened next is added to the trail. */
export function useGoTo() {
  const router = useRouter();
  return (kind: DocKind, id: number) => {
    followTrail();
    router.push(documentHref(kind, id));
  };
}

/** Away from a document that is no more: to the one it was opened from, or its list. */
export function useLeave(stop: TrailStop) {
  const router = useRouter();
  const { list, stops } = useDocTrail(stop);
  const before = stops.at(-2);
  return () => {
    if (before) followTrail();
    // the browser's Back then doesn't return to it
    router.replace(before ? documentHref(before.kind, before.id) : (list?.href ?? listPath(stop.kind)));
  };
}

export interface StepWords {
  title: MessageKey;
  body: MessageKey;
  button: MessageKey;
  /** said once it is done */
  done: MessageKey;
  danger?: boolean;
  /** it has to be given a reason: the label of the box */
  reason?: MessageKey;
}

/** The words of the three steps that most of them have. */
export function usualSteps(of: "quotations" | "invoices" | "adjustments" | "billing" | "payables"): Record<"issue" | "void" | "delete", StepWords> {
  return {
    issue: { title: `${of}.issueTitle`, body: `${of}.issueBody`, button: `${of}.issue`, done: `${of}.issuedToast` },
    void: { title: `${of}.voidTitle`, body: `${of}.voidBody`, button: `${of}.void`, done: `${of}.voidedToast`, danger: true, reason: `${of}.voidReason` },
    delete: { title: `${of}.deleteTitle`, body: `${of}.deleteBody`, button: `${of}.delete`, done: `${of}.deletedToast`, danger: true },
  };
}

/**
 * The steps that are asked about first: issue, void, delete and the like. `run`
 * does it and returns what the message about it needs; when it fails, the
 * question stays open and says why.
 */
export function useSteps<S extends string>({
  words,
  failed,
  reference,
  about,
  explain,
  run,
}: {
  words: Record<S, StepWords>;
  /** said when it did not work */
  failed: MessageKey | Record<S, MessageKey>;
  /** the number, or which draft */
  reference: string;
  /** what else the questions name */
  about?: MessageVars;
  /** the reason it did not work, where the words of the server are not enough */
  explain?: (error: unknown) => ReturnType<typeof errorText>;
  run: (step: S, reason: string) => Promise<MessageVars | void>;
}) {
  const t = useT();
  const [asked, setAsked] = React.useState<S | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<ReturnType<typeof errorText> | null>(null);

  const confirm = async (reason: string) => {
    if (!asked) return;
    setBusy(true);
    setError(null);
    try {
      const vars = await run(asked, reason);
      setAsked(null);
      toast.success(t(words[asked].done, vars ?? {}));
    } catch (e) {
      const said = explain?.(e) ?? errorText(e, t("sales.somethingWrong"));
      setError(said);
      toast.error(t(typeof failed === "string" ? failed : failed[asked]), { description: said.message });
    } finally {
      setBusy(false);
    }
  };
  const w = asked ? words[asked] : null;
  return {
    ask: (step: S) => {
      setError(null);
      setAsked(step);
    },
    question: (
      <ConfirmAction
        open={asked !== null}
        onOpenChange={(open) => (open ? undefined : setAsked(null))}
        title={w ? t(w.title, { ref: reference }) : ""}
        body={w ? t(w.body, about) : ""}
        button={w ? t(w.button) : ""}
        danger={w?.danger}
        needsReason={w?.reason !== undefined}
        reasonLabel={w?.reason ? t(w.reason) : undefined}
        busy={busy}
        error={error}
        onConfirm={(reason) => void confirm(reason)}
      />
    ),
  };
}
