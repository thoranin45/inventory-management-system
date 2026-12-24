"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";

import { PdfPages } from "@/components/documents/doc-preview";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { useT } from "@/lib/i18n/client";
import { counterReceipt } from "@/lib/query/counter-sales";
import { queryKeys } from "@/lib/query/keys";
import { cn } from "@/lib/utils";
import { CARD } from "./parts";

/** 80 mm on the screen are 302 px. From a root size of 16 px the paper grows with the page (22.5rem); below that it fits its box. */
function paperZoom(): number {
  const root = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return root < 16 ? 1 : (root * 22.5) / 302;
}

/** The 80 mm receipt of a sale, as it is printed. */
export function ReceiptPaper({ saleId, number, className }: { saleId: number; number: string; className?: string }) {
  const t = useT();
  const [zoom] = React.useState(paperZoom);
  const file = useQuery({ queryKey: queryKeys.counter.receipt(saleId), queryFn: () => counterReceipt(saleId), staleTime: Infinity });
  return (
    <section aria-label={t("counter.receipt")} className={cn(CARD, "wc-counter-list flex max-h-full flex-none flex-col overflow-y-auto bg-[var(--surface-sunken)]", className)}>
      {file.isError ? (
        <ErrorState error={file.error} onRetry={() => void file.refetch()} className="m-4" />
      ) : file.data ? (
        <PdfPages blob={file.data} zoom={zoom} label={number} />
      ) : (
        <LoadingState label={t("common.loading")} className="m-4" />
      )}
    </section>
  );
}
