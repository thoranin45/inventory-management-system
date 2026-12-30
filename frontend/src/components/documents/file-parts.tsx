"use client";

import * as React from "react";
import Link from "next/link";
import { Camera, TriangleAlert, Upload } from "lucide-react";

import { sourceHref } from "@/components/gl/ledger-copy";
import { isApiError } from "@/lib/api/errors";
import { ATTACHMENT_ACCEPT, ATTACHMENT_MAX_MB, SLIP_BANKS, type OtherDocument, type Slip } from "@/lib/api/schemas/attachments";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { cn } from "@/lib/utils";

/* What a document's own files and the files of a form that isn't saved yet have in common. */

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
export function FileDrop({ onFiles, disabled = false, slim = false }: {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  /** one line, where there is room beside each other */
  slim?: boolean;
}) {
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
        className={cn(target, "flex flex-1 gap-x-3 gap-y-[2px]", slim ? "flex-wrap py-2" : "flex-col py-3", over && "border-[var(--accent)] bg-[var(--accent-subtle)]")}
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

const documentHref = (doc: OtherDocument) =>
  doc.document_type === "JOURNAL_ENTRY" ? `/journal?open=${doc.id}` : sourceHref(doc.document_type, doc.id, doc.number);

/** Other documents that hold the same file or record the same transfer: most often one thing entered twice. */
export function AlsoOn({ slip, documents }: { slip: boolean; documents: OtherDocument[] }) {
  const t = useT();
  if (documents.length === 0) return null;
  return (
    <p className="mt-1 flex gap-[6px] text-[12px] text-[var(--warning)]">
      <TriangleAlert aria-hidden className="mt-[2px] h-[14px] w-[14px] flex-none" />
      <span>
        {t(slip ? "files.sameSlip" : "files.sameFile")}{" "}
        {documents.map((doc, index) => {
          const href = documentHref(doc);
          const label = doc.number ?? t("payables.draftRef", { id: doc.id });
          return (
            <React.Fragment key={`${doc.document_type}-${doc.id}`}>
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

/** "Transfer slip, SCB · 0011…": what its QR says. */
export function SlipLine({ slip }: { slip: Slip }) {
  const t = useT();
  const known = (SLIP_BANKS as readonly string[]).includes(slip.bank);
  const bank = known ? t(`banks.b${slip.bank as (typeof SLIP_BANKS)[number]}`) : t("banks.other", { code: slip.bank });
  return (
    <p className="text-[12px] text-[var(--muted)] [overflow-wrap:anywhere]">
      {t("files.slip", { bank })} · <span className="mono">{slip.reference}</span>
    </p>
  );
}
