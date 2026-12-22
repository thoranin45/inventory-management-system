"use client";

import * as React from "react";
import Link from "next/link";
import { Camera, Loader2, Paperclip, Trash2, TriangleAlert, Upload } from "lucide-react";
import { toast } from "sonner";

import { sourceHref } from "@/components/gl/ledger-copy";
import { ConfirmAction } from "@/components/invoices/doc-parts";
import { Button } from "@/components/ui/button";
import { isApiError } from "@/lib/api/errors";
import { ATTACHMENT_ACCEPT, ATTACHMENT_MAX_MB, type Attachment, type AttachmentDocument } from "@/lib/api/schemas/attachments";
import { businessDayAndTime, formatDocDate, formatFileSize } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { attachmentUrl, useAttachFiles, useAttachments, useRemoveAttachment, type RefusedFile } from "@/lib/query/attachments";
import { cn } from "@/lib/utils";
import { DocPane, useDocPane } from "./doc-preview";

/** Server messages from attachment_service.py. */
const REFUSED: [RegExp, MessageKey][] = [
  [/must be a readable PDF/, "files.errType"],
  [/^The file is larger than/, "files.errSize"],
  [/^The file is empty$/, "files.errEmpty"],
  [/^The photo has too many pixels$/, "files.errPixels"],
  [/^This file is already attached/, "files.errSame"],
  [/^A document can hold at most/, "files.errFull"],
  [/files can't be added to it$/, "files.errClosed"],
  [/^Attached file not found$/, "files.errGone"],
];

export function fileProblem(t: ReturnType<typeof useT>, error: unknown): string {
  if (!isApiError(error)) return t("common.somethingWrong");
  const known = REFUSED.find(([pattern]) => pattern.test(error.message));
  if (known) return t(known[1], { mb: ATTACHMENT_MAX_MB });
  // refused on the way, before the API saw it
  if (error.status === 413) return t("files.errSize", { mb: ATTACHMENT_MAX_MB });
  return error.userMessage;
}

/** Where files are dropped or chosen. A phone or tablet also gets a button that opens its camera. */
export function FileDrop({ onFiles, disabled = false }: { onFiles: (files: File[]) => void; disabled?: boolean }) {
  const t = useT();
  const [over, setOver] = React.useState(false);
  const choose = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    // choosing the same file again must count as a change
    event.currentTarget.value = "";
    if (files.length > 0) onFiles(files);
  };
  const target =
    "min-h-11 cursor-pointer items-center justify-center rounded-[var(--r-md)] border border-dashed border-[var(--border-strong)] px-3 text-center has-focus-visible:outline-2 has-focus-visible:outline-[var(--focus)]";
  return (
    <div className={cn("flex gap-2", disabled && "pointer-events-none opacity-60")}>
      <label
        className={cn(target, "flex flex-1 flex-col gap-[2px] py-3", over && "border-[var(--accent)] bg-[var(--accent-subtle)]")}
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          const files = Array.from(event.dataTransfer.files);
          if (files.length > 0 && !disabled) onFiles(files);
        }}
      >
        <input type="file" multiple accept={ATTACHMENT_ACCEPT} className="sr-only" disabled={disabled} onChange={choose} />
        <span className="flex items-center gap-2 text-[13px] font-medium">
          <Upload aria-hidden className="h-4 w-4 flex-none" />
          <span className="pointer-coarse:hidden">{t("files.drop")}</span>
          <span className="hidden pointer-coarse:inline">{t("files.choose")}</span>
        </span>
        <span className="text-[11.5px] text-[var(--muted)]">{t("files.types", { mb: ATTACHMENT_MAX_MB })}</span>
      </label>
      <label className={cn(target, "hidden flex-col gap-[2px] py-3 pointer-coarse:flex")}>
        <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={disabled} onChange={choose} />
        <Camera aria-hidden className="h-4 w-4" />
        <span className="text-[13px] font-medium">{t("files.takePhoto")}</span>
      </label>
    </div>
  );
}

/** The other documents that hold the same file: most often one bill entered twice. */
function SameFile({ file }: { file: Attachment }) {
  const t = useT();
  if (file.also_on.length === 0) return null;
  return (
    <p className="mt-1 flex gap-[6px] text-[12px] text-[var(--warning)]">
      <TriangleAlert aria-hidden className="mt-[2px] h-[14px] w-[14px] flex-none" />
      <span>
        {t("files.sameFile")}{" "}
        {file.also_on.map((doc, index) => {
          const href = file.document_type === "JOURNAL_ENTRY" ? `/journal?open=${doc.id}` : sourceHref(file.document_type, doc.id, doc.number);
          const label = doc.number ?? t("payables.draftRef", { id: doc.id });
          return (
            <React.Fragment key={doc.id}>
              {index > 0 ? ", " : null}
              {href ? (
                <Link href={href} target="_blank" className="mono underline">
                  {label}
                </Link>
              ) : (
                label
              )}
            </React.Fragment>
          );
        })}
      </span>
    </p>
  );
}

function FileRow({ file, open, paneId, onToggle, onRemove }: {
  file: Attachment;
  open: boolean;
  paneId: string;
  onToggle: () => void;
  onRemove: (() => void) | null;
}) {
  const { t, locale } = useI18n();
  const smaller = file.byte_size < file.original_size;
  return (
    <li className="border-b border-[var(--border)] py-2 last:border-b-0">
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className="mono flex h-9 w-9 flex-none items-center justify-center rounded-[var(--r-sm)] bg-[var(--surface-sunken)] text-[10.5px] font-semibold text-[var(--muted)]"
        >
          {file.content_type === "application/pdf" ? "PDF" : "JPG"}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium [overflow-wrap:anywhere]">{file.file_name}</div>
          <div className="text-[12px] text-[var(--muted)]">
            {[
              formatFileSize(file.byte_size),
              file.created_by,
              formatDocDate(businessDayAndTime(file.created_at)?.day, locale),
              smaller ? t("files.shrunk", { size: formatFileSize(file.original_size) }) : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
        </div>
        <Button
          size="sm"
          variant="secondary"
          className="flex-none"
          aria-expanded={open}
          aria-controls={open ? paneId : undefined}
          aria-label={t(open ? "files.hideFile" : "files.openFile", { name: file.file_name })}
          onClick={onToggle}
        >
          {t(open ? "files.hide" : "files.open")}
        </Button>
        {onRemove ? (
          <Button
            size="icon"
            variant="ghost"
            className="flex-none"
            aria-label={t("files.removeFile", { name: file.file_name })}
            title={t("files.remove")}
            onClick={onRemove}
          >
            <Trash2 aria-hidden className="h-4 w-4" />
          </Button>
        ) : null}
      </div>
      <SameFile file={file} />
    </li>
  );
}

/**
 * GL4 (board 23): the photos and PDFs kept with a document, in its drawer.
 * A file opens beside the drawer like the document's own PDF. Shows nothing
 * for a document that has no files and takes none (it is void or decided).
 */
export function AttachmentsSection({ type, id, status }: { type: AttachmentDocument; id: number; status: string }) {
  const t = useT();
  const query = useAttachments(type, id, status);
  const attach = useAttachFiles();
  const remove = useRemoveAttachment();
  const paneId = React.useId();
  const pane = useDocPane(`${type}-${id}`);
  const [step, setStep] = React.useState({ n: 0, all: 0 });
  const [refused, setRefused] = React.useState<RefusedFile[]>([]);
  const [removing, setRemoving] = React.useState<Attachment | null>(null);

  if (query.isError) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--muted)]" role="alert">
        {t("files.loadFailed")}
        <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
          {t("common.tryAgain")}
        </Button>
      </div>
    );
  }
  if (!query.data) return null;
  const { items, can_add: canAdd, can_remove: canRemove, max_files: maxFiles } = query.data;
  if (items.length === 0 && !canAdd && refused.length === 0) return null;

  const docs = items.map((file) => ({ key: String(file.id), label: file.file_name, path: attachmentUrl(file.id) }));
  const shownKey = pane.open ? (docs.find((doc) => doc.key === pane.doc) ?? docs[0])?.key : null;

  const add = (files: File[]) => {
    setRefused([]);
    setStep({ n: 1, all: files.length });
    attach.mutate(
      { type, id, files, onFile: (n) => setStep({ n, all: files.length }) },
      {
        onSuccess: (result) => {
          setRefused(result.refused);
          if (result.added.length > 0) toast.success(t("files.added", { n: result.added.length }));
        },
      },
    );
  };

  return (
    <section aria-label={t("files.title")}>
      <h3 className="wc-section-label mb-2">
        {t("files.title")}
        {items.length > 0 ? ` (${items.length})` : null}
      </h3>
      {items.length > 0 ? (
        <ul className="mb-2 rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] px-3">
          {items.map((file) => {
            const open = shownKey === String(file.id);
            return (
              <FileRow
                key={file.id}
                file={file}
                open={open}
                paneId={paneId}
                onToggle={() => (open ? pane.hide() : pane.show(String(file.id)))}
                onRemove={canRemove ? () => setRemoving(file) : null}
              />
            );
          })}
        </ul>
      ) : null}
      {canAdd && items.length < maxFiles ? <FileDrop onFiles={add} disabled={attach.isPending} /> : null}
      {canAdd && items.length >= maxFiles ? (
        <p className="text-[12px] text-[var(--muted)]">{t("files.full", { n: maxFiles })}</p>
      ) : null}
      {canAdd && !canRemove ? <p className="mt-1 text-[12px] text-[var(--muted)]">{t("files.adminsRemove")}</p> : null}
      {/* not aria-live: a dialog that opens over the drawer hides everything but [aria-live] and what holds it */}
      {attach.isPending ? (
        <p role="status" className="mt-2 flex items-center gap-2 text-[12.5px] text-[var(--muted)]">
          <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
          {t("files.working", { n: step.n, all: step.all })}
        </p>
      ) : null}
      {refused.length > 0 ? (
        <ul role="alert" className="mt-2 flex flex-col gap-1 text-[12.5px] text-[var(--danger)]">
          {refused.map((file, index) => (
            <li key={index} className="[overflow-wrap:anywhere]">
              {file.name}: {fileProblem(t, file.error)}
            </li>
          ))}
        </ul>
      ) : null}
      <DocPane id={paneId} docs={docs} pane={pane} />
      <ConfirmAction
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
        title={t("files.removeTitle", { name: removing?.file_name ?? "" })}
        body={t("files.removeBody")}
        button={t("files.remove")}
        danger
        busy={remove.isPending}
        error={remove.isError ? { message: fileProblem(t, remove.error) } : null}
        onConfirm={() => {
          if (!removing) return;
          remove.mutate(removing, {
            onSuccess: () => {
              setRemoving(null);
              toast.success(t("files.removed"));
            },
          });
        }}
      />
    </section>
  );
}

/** In a list row, next to the document's number: it has files. */
export function FileCount({ n }: { n: number | undefined }) {
  const t = useT();
  if (!n) return null;
  return (
    <span className="ml-2 inline-flex items-center gap-[3px] whitespace-nowrap font-sans text-[12px] font-normal text-[var(--muted)]" title={t("files.count", { n })}>
      <Paperclip aria-hidden className="h-[13px] w-[13px]" />
      <span aria-hidden>{n}</span>
      <span className="sr-only">{t("files.count", { n })}</span>
    </span>
  );
}
