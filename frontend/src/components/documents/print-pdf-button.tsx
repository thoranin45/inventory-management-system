"use client";

import { useMutation } from "@tanstack/react-query";
import { Loader2, Printer } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { bffBinary } from "@/lib/api/binary";
import { isApiError } from "@/lib/api/errors";
import { useT } from "@/lib/i18n/client";
import { usePrintPdf } from "@/lib/pdf/print";

/** Straight to the browser's print dialog, at the paper size the PDF has. */
export function PrintPdfButton({ path, label, failed, className }: { path: string; label: string; failed: string; className?: string }) {
  const t = useT();
  const print = usePrintPdf();
  const file = useMutation({
    mutationFn: () => bffBinary(path),
    retry: false,
    onSuccess: (pdf) => print(pdf.blob),
    onError: (error) => toast.error(failed, { description: isApiError(error) ? error.userMessage : t("sales.somethingWrong") }),
  });
  return (
    <Button variant="secondary" className={className} disabled={file.isPending} onClick={() => file.mutate()}>
      {file.isPending ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <Printer aria-hidden className="h-4 w-4" />}
      {label}
    </Button>
  );
}
