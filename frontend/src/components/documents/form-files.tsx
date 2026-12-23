"use client";

import * as React from "react";
import { Loader2, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import type { AttachmentDocument, SlipRead } from "@/lib/api/schemas/attachments";
import { formatFileSize } from "@/lib/format";
import { useT } from "@/lib/i18n/client";
import { readSlip, useAttachFiles } from "@/lib/query/attachments";
import { AlsoOn, FileDrop, fileProblem, SlipLine } from "./file-parts";

interface FormFile {
  key: number;
  file: File;
  /** null while the slip is being read */
  read: SlipRead | null;
}

/**
 * Files chosen in a form whose document does not exist yet. The QR of a
 * transfer slip is read as soon as it is chosen, so the reference and a slip
 * that was used before are known while there is still time.
 */
export function useFormFiles(onReference?: (reference: string) => void, salesOrderId?: number) {
  const t = useT();
  const attach = useAttachFiles();
  const [files, setFiles] = React.useState<FormFile[]>([]);
  const lastKey = React.useRef(0);

  const add = (more: File[]) => {
    const added = more.map((file) => ({ key: ++lastKey.current, file, read: null }));
    setFiles((list) => [...list, ...added]);
    for (const { key, file } of added) {
      // not being able to read it is no reason to stop: the file can be attached all the same
      void readSlip(file, salesOrderId).catch(() => ({ slip: null, also_on: [] })).then((read) => {
        setFiles((list) => list.map((item) => (item.key === key ? { ...item, read } : item)));
        if (read.slip) onReference?.(read.slip.reference);
      });
    }
  };

  /** The document is saved and stands, whatever happens to its files. */
  const attachTo = async (type: AttachmentDocument, id: number) => {
    if (files.length === 0) return;
    const { refused } = await attach.mutateAsync({ type, id, files: files.map((item) => item.file) });
    if (refused.length > 0) {
      const reason = refused.map((file) => `${file.name}: ${fileProblem(t, file.error)}`).join(" ");
      toast.error(t("files.notAttached"), { description: t("files.notAttachedHint", { reason }), duration: 15_000 });
    }
  };

  return {
    files,
    add,
    drop: (key: number) => setFiles((list) => list.filter((item) => item.key !== key)),
    clear: () => setFiles([]),
    attachTo,
    isAttaching: attach.isPending,
  };
}

export function FormFiles({ label, files, disabled, slip = false }: {
  label: string;
  files: ReturnType<typeof useFormFiles>;
  disabled: boolean;
  /** The form asks for a slip: say so when a photo shows none. */
  slip?: boolean;
}) {
  const t = useT();
  const labelId = React.useId();
  return (
    <div role="group" aria-labelledby={labelId} className="flex flex-col gap-[5px]">
      <span id={labelId} className="text-[12px] font-medium">
        {label}
      </span>
      {files.files.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {files.files.map(({ key, file, read }) => (
            <li key={key} className="text-[13px]">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{file.name}</span>
                <span className="flex-none text-[12px] text-[var(--muted)]">{formatFileSize(file.size)}</span>
                <Button type="button" size="icon" variant="ghost" disabled={disabled} aria-label={t("files.dropOne", { name: file.name })} onClick={() => files.drop(key)}>
                  <X aria-hidden className="h-4 w-4" />
                </Button>
              </div>
              <div role="status">
                {read === null ? (
                  <p className="flex items-center gap-2 text-[12px] text-[var(--muted)]">
                    <Loader2 aria-hidden className="h-3 w-3 animate-spin" />
                    {t("files.slipReading")}
                  </p>
                ) : read.slip ? (
                  <>
                    <SlipLine slip={read.slip} />
                    <AlsoOn slip documents={read.also_on} />
                    <p className="text-[12px] text-[var(--muted)]">{t("files.slipNote")}</p>
                  </>
                ) : slip && file.type.startsWith("image/") ? (
                  <p className="text-[12px] text-[var(--muted)]">{t("files.slipNone")}</p>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <FileDrop onFiles={files.add} disabled={disabled} />
    </div>
  );
}
