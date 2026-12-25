"use client";

import * as React from "react";
import { Loader2, Paperclip, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { ConfirmAction } from "@/components/invoices/doc-parts";
import { Button } from "@/components/ui/button";
import type { Attachment, AttachmentDocument } from "@/lib/api/schemas/attachments";
import { businessDayAndTime, formatDocDate, formatFileSize } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import { attachmentUrl, useAttachFiles, useAttachments, useRemoveAttachment, type RefusedFile } from "@/lib/query/attachments";
import { DocPane, useDocPane } from "./doc-preview";
import { AlsoOn, FileDrop, fileProblem, SlipLine } from "./file-parts";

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
          {file.slip ? <SlipLine slip={file.slip} /> : null}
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
      <AlsoOn slip={file.slip !== null} documents={file.also_on} />
    </li>
  );
}

/**
 * GL4 (board 23): the photos and PDFs kept with a document, in its drawer.
 * A file opens beside the drawer like the document's own PDF. Shows nothing
 * for a document that has no files and takes none (it is void or decided).
 */
export function AttachmentsSection({
  type,
  id,
  status,
  card = false,
}: {
  type: AttachmentDocument;
  id: number;
  status: string;
  /** a card of its own, as the parts of an order's page are */
  card?: boolean;
}) {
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
    <section
      aria-label={t("files.title")}
      className={card ? "rounded-[var(--r-lg)] border border-[var(--border)] bg-[var(--surface)] px-5 pb-5 pt-4" : undefined}
    >
      <h3 className={card ? "mb-2 text-[14px] font-semibold" : "wc-section-label mb-2"}>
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
