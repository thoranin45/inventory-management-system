"use client";

import * as React from "react";
import type { UseMutationResult } from "@tanstack/react-query";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { isApiError } from "@/lib/api/errors";
import { useT } from "@/lib/i18n/client";
import { shipErrorMessage } from "@/lib/order-copy";
import { ActionError, StockEffect, type StockEffectKind } from "./order-dialog-parts";
import { useOrderCopy } from "./use-order-copy";

/**
 * One step of an order: a dialog that says what the step does to the stock
 * (D-R5-2), then the request. The order never looks changed before the backend
 * has confirmed it; a refusal shows its reason and request ID here.
 */
export function OrderActionDialog<T>({
  id,
  open,
  onOpenChange,
  title,
  description,
  effect,
  keep,
  action,
  busy,
  failed,
  danger = false,
  mutation,
  onDone,
  children,
}: {
  id: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  effect: StockEffectKind;
  /** the button that leaves everything as it is */
  keep: string;
  action: string;
  busy: string;
  /** the toast's heading when it was refused */
  failed: string;
  danger?: boolean;
  mutation: UseMutationResult<T, unknown, number>;
  onDone: (result: T) => void;
  children?: React.ReactNode;
}) {
  const t = useT();
  const copy = useOrderCopy();
  const explain = (error: unknown): { message: string; requestId?: string } => {
    if (!isApiError(error)) return { message: error instanceof Error ? error.message : t("sales.somethingWrong") };
    const known = shipErrorMessage(error.message);
    return { message: known ? copy(known) : error.userMessage, requestId: error.requestId };
  };
  const refusal = mutation.isError ? explain(mutation.error) : null;
  const change = (next: boolean) => {
    if (!next && mutation.isError) mutation.reset(); // asked again later, it starts without the old refusal
    onOpenChange(next);
  };
  const run = () =>
    mutation.mutate(id, {
      onSuccess: (result) => {
        onOpenChange(false);
        onDone(result);
      },
      onError: (error) => {
        const { message, requestId } = explain(error);
        toast.error(failed, { description: requestId ? `${message} · ${t("task.requestRef", { id: requestId })}` : message });
      },
    });
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent title={title} description={description}>
        <StockEffect kind={effect} />
        {children}
        {refusal ? <ActionError message={refusal.message} requestId={refusal.requestId} className="mt-2" /> : null}
        <div className="mt-2 flex flex-wrap justify-end gap-2">
          <DialogClose asChild>
            <Button variant="ghost">{keep}</Button>
          </DialogClose>
          <Button variant={danger ? "danger" : "primary"} onClick={run} disabled={mutation.isPending}>
            {mutation.isPending ? busy : action}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
