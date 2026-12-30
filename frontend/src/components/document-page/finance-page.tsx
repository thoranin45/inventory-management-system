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
import type { HistoryEvent, PageKind } from "@/lib/api/schemas/document-trail";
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
export type FinanceKind = Exclude<PageKind, "SALES_ORDER" | "PURCHASE_ORDER">;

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

/** A page of the office: its paper, the ways to send it, its steps and its history are the same for all. */
export function FinancePage({
  stop,
  status,
  badge,
  party,
  total,
  docs = [],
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
  stop: TrailStop & { kind: FinanceKind };
  status: string;
  badge: React.ReactNode;
  party: string;
  total: { label: string; value: React.ReactNode };
  /** the paper of it; none when it came on somebody else's */
  docs?: PreviewDoc[];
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
  // a supplier's bill came from them: there is nothing of ours to send
  const paper = kind === "SUPPLIER_BILL" ? null : (kind.toLowerCase() as LineKind);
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
        linked={<LinkedDocuments links={trail.data?.links ?? []} />}
        banner={banner}
        status={
          <StatusCard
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
          <LineDocument kind={paper} docId={id} open={sending === "line"} onOpenChange={(open) => setSending(open ? "line" : null)} />
        </>
      ) : null}
    </OnPage>
  );
}

/** From one document to another: what is opened next is added to the trail. */
export function useGoTo() {
  const router = useRouter();
  return (kind: PageKind, id: number) => {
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
  run,
}: {
  words: Record<S, StepWords>;
  failed: MessageKey;
  /** the number, or which draft */
  reference: string;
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
      const said = errorText(e, t("sales.somethingWrong"));
      setError(said);
      toast.error(t(failed), { description: said.message });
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
        body={w ? t(w.body) : ""}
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
