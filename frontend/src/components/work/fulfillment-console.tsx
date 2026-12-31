"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueries } from "@tanstack/react-query";
import { ChevronRight, Printer, RefreshCw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Banner, EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import { useOrderCopy } from "@/components/orders/use-order-copy";
import { useSession } from "@/components/session-provider";
import { isApiError } from "@/lib/api/errors";
import { plainNumber, scannableBarcode, unitsPerScan } from "@/lib/api/schemas/units";
import { compareDecimals, subtractDecimals, sumDecimals } from "@/lib/decimal";
import { formatQty } from "@/lib/format";
import { useI18n, useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { newId } from "@/lib/idempotent-draft";
import { attentionMessage, scanErrorKey } from "@/lib/order-copy";
import { queryKeys } from "@/lib/query/keys";
import {
  resolveBarcode,
  useCompletePacking,
  useCompletePicking,
  useProductLookup,
  useSalesOrder,
  useSalesOrders,
  useScanPack,
  useScanPick,
  useStartPicking,
  useUndoPack,
  useUndoPick,
  type ProductLite,
  type ScanArgs,
  type UndoArgs,
} from "@/lib/query/sales";
import { fulfillmentFailureIsDefinitive } from "@/lib/workflow/fulfillment-failure";
import { READY_MESSAGE, initialScanContext, scanReducer, type AmbiguityCandidate, type ScanContext } from "./scan-machine";
import { useScanner } from "./use-scanner";
import { useBeep } from "./use-beep";
import { CameraBarcodeScanner } from "./camera-barcode-scanner";
import { englishConsoleMessage, renderConsoleMessage, type ConsoleMessage, type MessageVar } from "./console-message";
import { WorkConsoleLayout } from "./work-console-layout";
import { ScanPanel } from "./scan-panel";
import { WorkLine } from "./work-line";
import { ProgressRing } from "./progress-ring";
import { AllocationPicker } from "./allocation-picker";
import { CountDialog, type CountTarget } from "./count-dialog";
import { FulfillmentHolderNote } from "./fulfillment-holder";
import { OrderNotes } from "@/components/sales/order-details";
import { PrintPreview } from "./print-preview";
import {
  allocationsWithLocal,
  buildAmbiguityCandidates,
  buildCompletePayload,
  everyAllocationDone,
  findItemByAllocation,
  HELD_POLL_MS,
  heldByOther,
  mergeScanResult,
  reconcileAfterResync,
  seqAfter,
  type LocalProgress,
  type LocalSeq,
} from "./fulfillment-logic";

type Mode = "pick" | "pack";

interface ModeCfg {
  queueHref: string;
  requiredStatus: string;
  doneField: "picked_quantity" | "packed_quantity";
  limitField: "quantity" | "picked_quantity";
  /** suffix of this mode's message keys ("Pick" | "Pack") */
  k: "Pick" | "Pack";
}
const MODES: Record<Mode, ModeCfg> = {
  pick: { queueHref: "/picking", requiredStatus: "PICKING", doneField: "picked_quantity", limitField: "quantity", k: "Pick" },
  pack: { queueHref: "/packing", requiredStatus: "PACKING", doneField: "packed_quantity", limitField: "picked_quantity", k: "Pack" },
};

/** Where an order that is not in this console's stage is worked on now. */
function nextStage(status: string, orderId: number, soNumber: string | null): { href: string; label: MessageKey } {
  if (status === "PACKING") return { href: `/packing/${orderId}`, label: "fulfil.openPacking" };
  // picking starts from a confirmed order, on the picking page itself
  if (status === "PICKING" || status === "CONFIRMED") return { href: `/picking/${orderId}`, label: "fulfil.openPicking" };
  const search = encodeURIComponent(soNumber ?? "");
  if (status === "READY_TO_SHIP") return { href: `/shipping?search=${search}`, label: "fulfil.openShipping" };
  return { href: `/sales?search=${search}`, label: "fulfil.viewOrder" };
}

const EMPTY_LOOKUP: Record<number, ProductLite> = {};
const HELD_BY_OTHER = "FULFILLMENT_HELD_BY_OTHER";

/**
 * A scan or undo that was sent, and sent again, without an answer. It may or
 * may not have counted. While one exists nothing else is sent for this order;
 * sending the same one again (same key) is how it is settled: the backend
 * counts it once and answers with the result.
 */
type Unanswered = { kind: "scan"; vars: ScanArgs } | { kind: "undo"; vars: UndoArgs; itemId: number };

export function FulfillmentConsole({ orderId, mode }: { orderId: number; mode: Mode }) {
  const cfg = MODES[mode];
  const { t } = useI18n();
  const copy = useOrderCopy();
  /** this mode's variant of a message key, e.g. mk("fulfil.complete") → "fulfil.completePick" */
  const mk = React.useCallback((base: string) => `${base}${cfg.k}` as MessageKey, [cfg.k]);
  const verb = t(mk("fulfil.verb"));
  const router = useRouter();
  const userId = useSession().user.id;
  // while someone else works on the order, look again now and then: it may be free, or theirs no longer
  const detailQ = useSalesOrder(orderId, (order) => (heldByOther(order?.fulfillment_holder, userId) ? HELD_POLL_MS : false));
  const detail = detailQ.data;
  const held = heldByOther(detail?.fulfillment_holder, userId);

  const productIds = React.useMemo(() => (detail ? detail.items.map((i) => i.product_id) : []), [detail]);
  const lookupQ = useProductLookup(productIds);
  const lookup = React.useMemo(() => lookupQ.data ?? EMPTY_LOOKUP, [lookupQ.data]);
  const productNameOf = React.useCallback(
    (id: number) => lookup[id]?.product_name ?? t("receive.productFallback", { id }),
    [lookup, t],
  );

  // Compose the order-level attention reason from the work-queue row (the
  // detail endpoint doesn't expose it — same gap handled in Phase 3).
  const attnQ = useSalesOrders(
    detail?.so_number ? { page: 1, page_size: 5, search: detail.so_number } : { page: 1, page_size: 1 },
  );
  const attentionReason = (detail && attnQ.data?.items.find((r) => r.id === orderId)?.attention_reason) || null;

  // Resolve each distinct line barcode once for lot / expiry visibility (FEFO).
  const barcodes = React.useMemo(
    () =>
      Array.from(
        new Set(
          Object.values(lookup)
            .map(scannableBarcode)
            .filter((b): b is string => !!b),
        ),
      ),
    [lookup],
  );
  const resolveQs = useQueries({
    queries: barcodes.map((b) => ({
      queryKey: queryKeys.scanResolve(b, mode === "pick" ? "pick" : "pack"),
      queryFn: () => resolveBarcode(b, mode === "pick" ? "pick" : "pack"),
      staleTime: 60_000,
      retry: false,
    })),
  });
  const batchInfo = React.useMemo(() => {
    // batch_id -> { lot_no, expiry_date, days_to_expiry, is_expired, is_near_expiry }
    const map: Record<number, { lot_no: string | null; expiry_date: string | null; days_to_expiry: number | null; is_expired: boolean; is_near_expiry: boolean }> = {};
    for (const q of resolveQs) {
      for (const b of q.data?.batches ?? []) {
        map[b.id] = {
          lot_no: b.lot_no,
          expiry_date: b.expiry_date,
          days_to_expiry: b.days_to_expiry,
          is_expired: b.is_expired,
          is_near_expiry: b.is_near_expiry,
        };
      }
    }
    return map;
  }, [resolveQs]);

  const [local, setLocal] = React.useState<LocalProgress>({});
  // someone else's order: what this page counted earlier is history (adjust-during-render, no effect needed)
  if (held && Object.keys(local).length > 0) setLocal({});
  // when each local entry was recorded, so an older order GET never overwrites it
  const seqRef = React.useRef(0);
  const localSeqRef = React.useRef<LocalSeq>({});
  // a ref so every handler reads it synchronously (no stale render), mirrored for rendering
  const unansweredRef = React.useRef<Unanswered[]>([]);
  const [unanswered, setUnanswered] = React.useState<Unanswered[]>([]);

  const [flash, setFlash] = React.useState<Record<number, "hit" | "miss">>({});
  const [lineActivity, setLineActivity] = React.useState<Record<number, ConsoleMessage>>({});
  // the key spec behind the scan machine's current message (rendered in the UI language)
  const [scanSpec, setScanSpec] = React.useState<ConsoleMessage | null>(null);
  const [targetItemId, setTargetItemId] = React.useState<number | null>(null);
  const refocusRef = React.useRef<() => void>(() => {});
  const [scan, dispatch] = React.useReducer(scanReducer, initialScanContext);
  const [kbActive, setKbActive] = React.useState(false);
  const [ambig, setAmbig] = React.useState<{ code: string; productName: string; candidates: AmbiguityCandidate[] } | null>(null);
  /** the line whose quantity is being typed */
  const [countItemId, setCountItemId] = React.useState<number | null>(null);
  /** how much the last scan or typed quantity counted, per allocation */
  const [lastCount, setLastCount] = React.useState<Record<number, string>>({});
  const [previewOpen, setPreviewOpen] = React.useState(false);
  const [cameraOpen, setCameraOpen] = React.useState(false);

  const { enabled: soundOn, setEnabled: setSoundOn, beepOk, beepBad } = useBeep();

  const startMut = useStartPicking();
  const scanPickMut = useScanPick();
  const scanPackMut = useScanPack();
  const completePickMut = useCompletePicking();
  const completePackMut = useCompletePacking();
  const undoPickMut = useUndoPick();
  const undoPackMut = useUndoPack();
  const scanMut = mode === "pick" ? scanPickMut : scanPackMut;
  const completeMut = mode === "pick" ? completePickMut : completePackMut;
  const undoMut = mode === "pick" ? undoPickMut : undoPackMut;
  const scanning = scanMut.isPending;
  const locked = unanswered.length > 0;
  /** no answer yet: the same request is on its way again */
  const resending = [scanMut, undoMut].some((m) => m.isPending && (locked || m.failureCount > 0));

  const changeUnanswered = React.useCallback((next: Unanswered[]) => {
    unansweredRef.current = next;
    setUnanswered(next);
  }, []);
  /** the outcome is known now; was it one we had been waiting for? */
  const settle = React.useCallback(
    (operationKey: string): boolean => {
      const rest = unansweredRef.current.filter((u) => u.vars.operationKey !== operationKey);
      if (rest.length === unansweredRef.current.length) return false;
      changeUnanswered(rest);
      return true;
    },
    [changeUnanswered],
  );
  const markUnanswered = React.useCallback(
    (u: Unanswered) => {
      if (unansweredRef.current.some((x) => x.vars.operationKey === u.vars.operationKey)) return;
      changeUnanswered([...unansweredRef.current, u]);
    },
    [changeUnanswered],
  );

  const say = React.useCallback((spec: ConsoleMessage) => {
    setScanSpec(spec);
    return englishConsoleMessage(spec);
  }, []);

  /** record a confirmed backend response for its allocation (the response is the authority) */
  const recordResult = React.useCallback((data: Parameters<typeof mergeScanResult>[1]) => {
    seqRef.current += 1;
    localSeqRef.current = { ...localSeqRef.current, [data.allocation_id]: seqRef.current };
    setLocal((p) => mergeScanResult(p, data));
  }, []);

  /** Show the server's counts. Only figures recorded before this GET started give way to it. */
  const refreshCounts = React.useCallback(async () => {
    const startSeq = seqRef.current;
    const result = await Promise.resolve()
      .then(() => detailQ.refetch())
      .catch(() => null);
    if (!result?.isSuccess) return;
    // read the LIVE sequence map: a response confirmed while the GET was in
    // flight is newer than the snapshot and must survive
    const seqNow = localSeqRef.current;
    localSeqRef.current = seqAfter(seqNow, startSeq);
    setLocal((current) => reconcileAfterResync(current, seqNow, startSeq).local);
  }, [detailQ]);

  const flashTimers = React.useRef(new Map<number, number>());
  React.useEffect(() => {
    const timers = flashTimers.current;
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, []);
  const flashLine = React.useCallback((allocId: number, kind: "hit" | "miss") => {
    setFlash((f) => ({ ...f, [allocId]: kind }));
    window.clearTimeout(flashTimers.current.get(allocId));
    const timer = window.setTimeout(() => {
      flashTimers.current.delete(allocId);
      setFlash((f) => {
        const n = { ...f };
        delete n[allocId];
        return n;
      });
    }, 650);
    flashTimers.current.set(allocId, timer);
  }, []);

  const allocations = React.useMemo(() => (detail ? allocationsWithLocal(detail, local) : []), [detail, local]);
  const allComplete = allocations.length > 0 && everyAllocationDone(allocations, cfg.doneField);

  const productByBarcode = React.useCallback(
    (code: string) => Object.values(lookup).find((p) => unitsPerScan(p, code) !== null) ?? null,
    [lookup],
  );

  const openAmbiguity = React.useCallback(
    async (code: string) => {
      const product = productByBarcode(code);
      // sold in two units, a product is on two lines
      const allocs = (detail?.items ?? []).filter((i) => i.product_id === product?.id).flatMap((i) => i.fulfillment_allocations);
      let resolved: Awaited<ReturnType<typeof resolveBarcode>> | null = null;
      try {
        resolved = await resolveBarcode(code, mode === "pick" ? "pick" : "pack");
      } catch {
        /* expiry metadata is a bonus — proceed without it */
      }
      const candidates: AmbiguityCandidate[] = buildAmbiguityCandidates(allocs, resolved, local, cfg.doneField);
      dispatch({ type: "AMBIGUOUS", message: say({ key: "fulfil.errAllocationRequired" }), candidates });
      setAmbig({ code, productName: product?.product_name ?? code, candidates });
    },
    [productByBarcode, detail, local, cfg.doneField, mode, say],
  );

  /** Send one physical scan or one typed count. Sending the same `vars` again never counts it twice. */
  const sendScan = React.useCallback(
    (vars: ScanArgs) => {
      if (!detail) return;
      const counted = vars.allocation_id != null ? findItemByAllocation(detail, vars.allocation_id) : undefined;
      const code = vars.barcode ?? productNameOf(counted?.product_id ?? -1);
      dispatch({ type: "SUBMIT", code });
      scanMut.mutate(vars, {
        onSuccess: (data) => {
          recordResult(data);
          // answered late: the figures are from when it counted, and the order may have moved on since
          if (settle(vars.operationKey)) void refreshCounts();
          flashLine(data.allocation_id, "hit");
          beepOk();
          setTargetItemId(null);
          const scanned = productByBarcode(code);
          const counted = vars.quantity ?? (scanned && unitsPerScan(scanned, code)) ?? "1";
          setLastCount((m) => ({ ...m, [data.allocation_id]: counted }));
          const item = findItemByAllocation(detail, data.allocation_id);
          const done = formatQty(data[cfg.doneField]);
          const of = formatQty(data.quantity);
          const itId = item?.id;
          if (itId != null) setLineActivity((m) => ({ ...m, [itId]: { key: mk("fulfil.lineCounted"), vars: { done, of } } }));
          const merged = allocationsWithLocal(detail, mergeScanResult(local, data));
          const allDone = everyAllocationDone(merged, cfg.doneField);
          const name = lookup[item?.product_id ?? -1]?.product_name;
          dispatch(
            allDone
              ? { type: "COMPLETE", message: say({ key: mk("fulfil.everyLineDone") }) }
              : {
                  type: "MATCH",
                  message: say({
                    key: "fulfil.counted",
                    vars: { name: name ?? { k: "fulfil.item" }, id: data.allocation_id, done, of },
                  }),
                },
          );
        },
        onError: (err) => {
          const known = fulfillmentFailureIsDefinitive(isApiError(err) ? err : null);
          const waited = known && settle(vars.operationKey);
          const backendCode = isApiError(err) ? err.message : "";
          if (backendCode === "ALLOCATION_IDENTIFICATION_REQUIRED") {
            void openAmbiguity(code);
            return;
          }
          const product = productByBarcode(code);
          const item = detail.items.find((i) => i.product_id === product?.id);
          const firstAlloc = vars.barcode === undefined ? vars.allocation_id : item?.fulfillment_allocations[0]?.id;
          if (firstAlloc != null) flashLine(firstAlloc, "miss");
          beepBad();
          const rid = isApiError(err) ? err.requestId : undefined;
          if (!known) {
            // the outcome is unknown: never "nothing counted"
            markUnanswered({ kind: "scan", vars });
            dispatch({ type: "ERROR", message: say({ key: "fulfil.scanUncertain", rid }), code: backendCode || null });
            return;
          }
          const key = scanErrorKey(backendCode);
          const spec: ConsoleMessage = key ? { key, rid } : { verbatim: isApiError(err) ? err.userMessage : "", rid };
          dispatch({ type: "ERROR", message: say(spec), code: backendCode || null });
          // time has passed, or someone else has the order: the counts here may be old
          if (waited || backendCode === HELD_BY_OTHER) void refreshCounts();
        },
        onSettled: () => refocusRef.current(),
      });
    },
    [detail, local, lookup, cfg, mk, say, flashLine, beepOk, beepBad, openAmbiguity, productByBarcode, productNameOf, scanMut, recordResult, settle, markUnanswered, refreshCounts],
  );

  const runCount = React.useCallback(
    (count: Omit<ScanArgs, "id" | "operationKey">) => {
      if (scanning || held || unansweredRef.current.length > 0) {
        beepBad(); // blocked: one scan at a time, none while an earlier outcome is unknown or on someone else's order
        return;
      }
      sendScan({ id: orderId, operationKey: newId(), ...count });
    },
    [orderId, scanning, held, beepBad, sendScan],
  );
  const runScan = React.useCallback(
    (code: string, allocationId?: number) => runCount({ barcode: code, allocation_id: allocationId }),
    [runCount],
  );

  const sendUndo = React.useCallback(
    (vars: UndoArgs, itemId: number) => {
      undoMut.mutate(vars, {
        onSuccess: (data) => {
          recordResult(data);
          // answered late: the figures are from when it counted, and the order may have moved on since
          if (settle(vars.operationKey)) void refreshCounts();
          beepOk();
          setLastCount((m) => ({ ...m, [data.allocation_id]: "1" }));
          const done = formatQty(data[cfg.doneField]);
          const of = formatQty(data.quantity);
          setLineActivity((m) => ({ ...m, [itemId]: { key: mk("fulfil.lineUndone"), vars: { done, of } } }));
          dispatch({ type: "MATCH", message: say({ key: mk("fulfil.undoneMessage"), vars: { id: data.allocation_id, done, of } }) });
        },
        onError: (err) => {
          beepBad();
          const rid = isApiError(err) ? err.requestId : undefined;
          const known = fulfillmentFailureIsDefinitive(isApiError(err) ? err : null);
          const waited = known && settle(vars.operationKey);
          if (!known) markUnanswered({ kind: "undo", vars, itemId });
          const key = known && isApiError(err) ? scanErrorKey(err.message) : null;
          const message: MessageVar = !known
            ? { k: "fulfil.undoUncertain" }
            : key
              ? { k: key }
              : isApiError(err)
                ? err.userMessage
                : { k: "fulfil.undoFailedShort" };
          const msg = typeof message === "object" ? t(message.k) : String(message);
          const activity: ConsoleMessage = rid
            ? { key: "fulfil.undoFailedRequest", vars: { id: rid } }
            : { key: "fulfil.undoFailedMsg", vars: { message } };
          setLineActivity((m) => ({ ...m, [itemId]: activity }));
          toast.error(t(mk("fulfil.undoFailed")), { description: rid ? `${msg} · ${t("task.requestRef", { id: rid })}` : msg });
          if (waited || (isApiError(err) && err.message === HELD_BY_OTHER)) void refreshCounts();
        },
        onSettled: () => refocusRef.current(),
      });
    },
    [undoMut, cfg.doneField, mk, t, say, beepOk, beepBad, recordResult, settle, markUnanswered, refreshCounts],
  );

  /** What an undo takes back: all of the last count (a carton, a typed quantity), then one piece at a time. */
  const undoQuantityOf = (allocationId: number): string => {
    const last = lastCount[allocationId] ?? "1";
    const done = allocations.find((a) => a.id === allocationId)?.[cfg.doneField] ?? "0";
    return compareDecimals(last, done) <= 0 ? last : "1";
  };
  const runUndo = (allocationId: number, itemId: number) => {
    if (!detail || held || undoMut.isPending || unansweredRef.current.length > 0) return;
    sendUndo({ id: orderId, operationKey: newId(), allocation_id: allocationId, quantity: undoQuantityOf(allocationId) }, itemId);
  };

  /** Send every unanswered scan / undo once more, each with its own key. */
  const sendAgain = () => {
    for (const u of unansweredRef.current) {
      if (u.kind === "scan") sendScan(u.vars);
      else sendUndo(u.vars, u.itemId);
    }
  };

  // Global hardware-wedge / typed / camera scans go through here. When a line
  // is targeted (operator tapped [Scan +1]) the scan is attributed to that
  // line's single allocation; otherwise the backend resolves it. Either way
  // it is one scan → one backend round-trip → authoritative response.
  const handleScannerInput = React.useCallback(
    (code: string) => {
      if (targetItemId != null && detail) {
        const it = detail.items.find((x) => x.id === targetItemId);
        const single = it && it.fulfillment_allocations.length === 1 ? it.fulfillment_allocations[0].id : undefined;
        runScan(code, single);
        return;
      }
      runScan(code);
    },
    [targetItemId, detail, runScan],
  );

  const scanner = useScanner({ onScan: handleScannerInput, disabled: !detail });
  React.useEffect(() => {
    refocusRef.current = scanner.focus;
  }, [scanner.focus]);

  const targetName =
    targetItemId != null
      ? (lookup[detail?.items.find((i) => i.id === targetItemId)?.product_id ?? -1]?.product_name ?? t("fulfil.itemLower"))
      : null;

  const chooseAllocation = (allocationId: number) => {
    const code = ambig?.code;
    setAmbig(null);
    if (unansweredRef.current.length > 0) {
      dispatch({ type: "AMBIGUITY_CANCELLED" }); // the choice would send a scan: blocked
      beepBad();
      return;
    }
    if (code) runScan(code, allocationId);
  };

  const runComplete = () => {
    if (!detail || held || unansweredRef.current.length > 0) return;
    completeMut.mutate(
      { id: orderId, allocations: buildCompletePayload(allocations) },
      {
        onSuccess: (data) => {
          toast.success(t(mk("fulfil.completedToast"), { order: data.so_number ?? t("sales.order") }));
          router.push(mode === "pick" ? `/packing/${orderId}` : "/packing");
        },
        onError: (err) => {
          const key = isApiError(err) ? scanErrorKey(err.message) : null;
          const msg = key ? t(key) : isApiError(err) ? err.userMessage : t("fulfil.couldNotComplete");
          const rid = isApiError(err) ? err.requestId : undefined;
          toast.error(t(mk("fulfil.completeFailed")), { description: rid ? `${msg} · ${t("task.requestRef", { id: rid })}` : msg });
          if (isApiError(err) && err.message === HELD_BY_OTHER) void refreshCounts();
        },
      },
    );
  };

  /** the operator-facing text of the scan state (machine messages are shown in the UI language) */
  const scanMessage = (s: ScanContext): string => {
    if (s.state === "SCANNING" && s.code) return t("fulfil.checking", { code: s.code });
    if (scanSpec && englishConsoleMessage(scanSpec) === s.message) return renderConsoleMessage(scanSpec, t);
    if (s.message === READY_MESSAGE) return t(held ? "fulfil.heldLine" : "fulfil.readyMessage");
    if (s.message === "Cancelled — scan again.") return t("fulfil.cancelledScanAgain");
    return s.message;
  };

  /* ----------------- render guards ----------------- */
  if (detailQ.isLoading) return <LoadingState label={t(mk("fulfil.loadingConsole"))} />;
  if (detailQ.isError && !detail) return <ErrorState error={detailQ.error} onRetry={() => void detailQ.refetch()} />;
  if (!detail) return <EmptyState message={t("fulfil.orderNotFound")} />;

  const status = detail.status.toUpperCase();

  // pick mode: allow starting from CONFIRMED
  if (mode === "pick" && status === "CONFIRMED") {
    return (
      <div className="flex flex-col gap-4">
        <Breadcrumb mode={mode} soNumber={detail.so_number} />
        <div className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-6">
          <h1 className="mono text-[18px] font-semibold">{detail.so_number}</h1>
          <p className="mt-1 text-[13px] text-[var(--muted)]">{t("fulfil.readyToPick")}</p>
          <Button
            className="mt-4 h-11"
            variant="primary"
            disabled={startMut.isPending}
            onClick={() =>
              startMut.mutate(orderId, {
                onSuccess: () => toast.success(t("fulfil.pickingStarted", { order: detail.so_number ?? "" })),
                onError: (err) => {
                  const msg = isApiError(err) ? err.userMessage : t("fulfil.startFailedFallback");
                  const rid = isApiError(err) ? err.requestId : undefined;
                  toast.error(t("fulfil.startFailed"), { description: rid ? `${msg} · ${t("task.requestRef", { id: rid })}` : msg });
                },
              })
            }
          >
            {startMut.isPending ? t("fulfil.starting") : t("fulfil.startPicking")}
          </Button>
        </div>
      </div>
    );
  }

  if (status !== cfg.requiredStatus) {
    const next = nextStage(status, orderId, detail.so_number);
    return (
      <div className="flex flex-col gap-4">
        <Breadcrumb mode={mode} soNumber={detail.so_number} />
        <div className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] p-6">
          <div className="text-[12px] font-semibold text-[var(--muted)]">{t(mk("fulfil.taskEyebrow"))}</div>
          <h1 className="mono text-[18px] font-semibold">{detail.so_number}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <StatusBadge status={status} />
            <span className="text-[13px] text-[var(--muted)]">{t(mk("fulfil.notInStage"), { order: detail.so_number ?? "" })}</span>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button asChild className="h-11" variant="primary">
              <Link href={next.href}>{t(next.label)}</Link>
            </Button>
            <Button asChild className="h-11" variant="secondary">
              <Link href={cfg.queueHref}>{t(mk("fulfil.backToQueue"))}</Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const totalRequired = sumDecimals(detail.items.map((i) => i.quantity), 3);
  const totalDone = sumDecimals(
    allocations.map((a) => a[cfg.doneField]),
    3,
  );
  const linesDone = detail.items.filter((it) => {
    const own = allocations.filter((a) => it.fulfillment_allocations.some((x) => x.id === a.id));
    return own.length > 0 && everyAllocationDone(own, cfg.doneField);
  }).length;

  const lockReason = held ? t("fulfil.heldLine") : locked ? t(resending ? "fulfil.resendingTitle" : "fulfil.unansweredTitle") : undefined;

  const lines = detail.items.map((it) => {
    const itemAllocs = allocations.filter((a) => it.fulfillment_allocations.some((x) => x.id === a.id));
    const done = sumDecimals(itemAllocs.map((a) => a[cfg.doneField]), 3);
    const p = lookup[it.product_id];
    const singleBatch = it.batch_allocations.length === 1 ? it.batch_allocations[0].batch_id : null;
    const bi = singleBatch != null ? batchInfo[singleBatch] : undefined;
    const anyExpired = itemAllocs.some((a) => a.batch_id != null && batchInfo[a.batch_id]?.is_expired);
    const flashKey = itemAllocs[0]?.id;
    const singleAlloc = it.fulfillment_allocations.length === 1 ? it.fulfillment_allocations[0].id : undefined;
    // Undo needs one specific allocation. For a single-allocation line that's
    // unambiguous; a multi-allocation line undoes the first with progress.
    const undoAlloc =
      singleAlloc ?? itemAllocs.find((a) => compareDecimals(a[cfg.doneField], "0") > 0)?.id ?? itemAllocs[0]?.id;
    return (
      <WorkLine
        key={it.id}
        anchorId={`wc-line-${it.id}`}
        name={p?.product_name ?? t("receive.productFallback", { id: it.product_id })}
        sku={p?.sku ?? String(it.product_id)}
        // the line already prefixes "lot", so an unresolved batch is just its id ("lot #7")
        lotLabel={bi?.lot_no ?? (singleBatch != null ? `#${singleBatch}` : null)}
        expiry={
          bi
            ? { days: bi.days_to_expiry, iso: bi.expiry_date, isExpired: bi.is_expired }
            : anyExpired
              ? { days: -1, iso: null, isExpired: true }
              : null
        }
        done={done}
        required={it.quantity}
        unit={it}
        undoQuantity={undoAlloc != null && compareDecimals(undoQuantityOf(undoAlloc), "1") !== 0 ? plainNumber(undoQuantityOf(undoAlloc)) : undefined}
        verb={verb}
        targeted={targetItemId === it.id}
        onEnterQuantity={() => setCountItemId(it.id)}
        // without a barcode there is nothing to scan: the quantity is typed
        onTargetScan={
          p && !scannableBarcode(p)
            ? undefined
            : () => {
                setTargetItemId((cur) => (cur === it.id ? null : it.id));
                refocusRef.current();
              }
        }
        onUndo={undoAlloc != null ? () => runUndo(undoAlloc, it.id) : undefined}
        undoDisabledReason={undoMut.isPending ? t("fulfil.undoInProgress") : lockReason}
        targetDisabledReason={lockReason}
        lastActivity={lineActivity[it.id] ? renderConsoleMessage(lineActivity[it.id], t) : null}
        busy={scanning || undoMut.isPending || locked || held}
        flash={flashKey != null ? (flash[flashKey] ?? null) : null}
      />
    );
  });

  const countItem = countItemId != null ? detail.items.find((it) => it.id === countItemId) : undefined;
  const countTargets: CountTarget[] = allocations
    .filter((a) => countItem?.fulfillment_allocations.some((x) => x.id === a.id))
    .map((a) => ({
      allocationId: a.id,
      label: a.lot_no ?? (a.batch_id != null ? t("receive.batchFallback", { id: a.batch_id }) : t("task.trackNone")),
      remaining: subtractDecimals(a[cfg.limitField], a[cfg.doneField], 3),
    }))
    .filter((a) => compareDecimals(a.remaining, "0") > 0);

  const unansweredBanner = resending ? (
    <Banner tone="info" title={t("fulfil.resendingTitle")}>
      {t("fulfil.resendingBody")}
    </Banner>
  ) : locked ? (
    <Banner
      tone="danger"
      title={t("fulfil.unansweredTitle")}
      actions={
        <Button size="sm" variant="secondary" onClick={sendAgain}>
          <RefreshCw aria-hidden className="h-4 w-4" />
          {t("common.tryAgain")}
        </Button>
      }
    >
      {t("fulfil.unansweredBody")}
    </Banner>
  ) : null;

  const side = (
    <>
      <ScanPanel
        scanState={scan.state}
        message={scanMessage(scan)}
        scanner={scanner}
        onFocusChange={setKbActive}
        onCameraOpen={() => {
          if (typeof document !== "undefined") (document.activeElement as HTMLElement | null)?.blur();
          setKbActive(false);
          setCameraOpen(true);
        }}
        sound={{ enabled: soundOn, setEnabled: setSoundOn }}
        disabled={scanning || locked || held}
        notNow={locked || held}
        targeting={targetName ? { label: t("fulfil.scanTarget", { name: targetName }), onClear: () => setTargetItemId(null) } : undefined}
        hint={t("fulfil.scanHint")}
      />
      <div className="flex gap-2">
        <Button
          variant="primary"
          className="h-11 min-w-0 flex-1"
          disabled={!allComplete || completeMut.isPending || locked || held}
          title={allComplete ? undefined : t(mk("fulfil.enabledOnce"))}
          onClick={runComplete}
        >
          {completeMut.isPending ? t("sales.completing") : t(mk("fulfil.complete"))}
        </Button>
        {/* phone and iPad: the preview is behind a small button, so the dock keeps to one row of buttons */}
        {mode === "pack" ? (
          <Button
            variant="secondary"
            size="icon"
            className="h-11 w-11 flex-none min-[1024px]:hidden"
            aria-label={t("fulfil.slipAndLabel")}
            title={t("fulfil.slipAndLabel")}
            onClick={() => setPreviewOpen(true)}
          >
            <Printer aria-hidden className="h-4 w-4" />
          </Button>
        ) : null}
      </div>
      <p className="wc-console-hint text-[12px] text-[var(--muted)]">
        {allComplete ? t("fulfil.allDoneHint") : t(mk("fulfil.enabledOnly"))}
      </p>

      {mode === "pack" ? (
        <div className="wc-preview-panel">
          <h2 className="wc-section-label mb-2">{t("fulfil.printData")}</h2>
          <PrintPreview orderId={orderId} productName={productNameOf} />
        </div>
      ) : null}
    </>
  );

  return (
    <>
      <WorkConsoleLayout
        kbActive={kbActive}
        breadcrumb={<Breadcrumb mode={mode} soNumber={detail.so_number} />}
        header={
          <div className="wc-work-head">
            <div className="min-w-0">
              <div className="text-[12px] font-semibold text-[var(--muted)]">{t(mk("fulfil.taskEyebrow"))}</div>
              <h1 className="mono text-[18px] font-semibold">{detail.so_number}</h1>
              <div className="text-[13px] text-[var(--muted)]">
                {t("fulfil.linesDone", { done: linesDone, total: detail.items.length })}
              </div>
            </div>
            <div className="ml-auto">
              <ProgressRing done={totalDone} total={totalRequired} label={t(mk("fulfil.progress"))} />
            </div>
          </div>
        }
        lines={
          <>
            {attentionReason ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-[var(--r-md)] border border-[color-mix(in_srgb,var(--warning)_38%,transparent)] bg-[var(--warning-subtle)] p-3 text-[13px]"
              >
                <TriangleAlert aria-hidden className="h-4 w-4 flex-none text-[var(--warning)]" />
                <span>{copy(attentionMessage(attentionReason))}</span>
              </div>
            ) : null}
            {detail.notes ? <OrderNotes notes={detail.notes} /> : null}
            <FulfillmentHolderNote
              orderId={orderId}
              holder={detail.fulfillment_holder}
              verbing={t(mk("fulfil.verbing"))}
              onChanged={() => void refreshCounts()}
            />
            {unansweredBanner}
            {lines}
          </>
        }
        side={side}
      />

      {ambig ? (
        <AllocationPicker
          open={!!ambig}
          onOpenChange={(v) => !v && setAmbig(null)}
          productName={ambig.productName}
          candidates={ambig.candidates}
          onChoose={chooseAllocation}
          onCancel={() => {
            setAmbig(null);
            dispatch({ type: "AMBIGUITY_CANCELLED" });
          }}
        />
      ) : null}

      {countItem && countTargets.length > 0 && !lockReason ? (
        <CountDialog
          key={countItem.id}
          title={t(mk("fulfil.countTitle"))}
          name={productNameOf(countItem.product_id)}
          targets={countTargets}
          units={lookup[countItem.product_id]?.units}
          base={lookup[countItem.product_id]?.unit_name}
          unitId={countItem.unit_id}
          onCount={(allocationId, quantity) => {
            setCountItemId(null);
            runCount({ allocation_id: allocationId, quantity });
          }}
          onClose={() => {
            setCountItemId(null);
            refocusRef.current();
          }}
        />
      ) : null}

      <CameraBarcodeScanner
        open={cameraOpen}
        onOpenChange={(v) => {
          setCameraOpen(v);
          if (!v) scanner.focus();
        }}
        title={t(mk("fulfil.cameraTitle"))}
        onDecode={(value) => {
          setCameraOpen(false);
          handleScannerInput(value);
        }}
      />

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent title={t("fulfil.printData")} description={t("fulfil.printDataDescription")}>
          <PrintPreview orderId={orderId} enabled={previewOpen} productName={productNameOf} />
          <div className="flex justify-end">
            <DialogClose asChild>
              <Button variant="ghost">{t("common.close")}</Button>
            </DialogClose>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Breadcrumb({ mode, soNumber }: { mode: Mode; soNumber: string | null }) {
  const t = useT();
  const cfg = MODES[mode];
  return (
    <nav className="flex items-center gap-1 text-[12px] text-[var(--muted)]" aria-label={t("fulfil.breadcrumb")}>
      <Link href={cfg.queueHref} className="inline-flex min-h-11 items-center font-medium hover:text-[var(--foreground)] min-[1024px]:min-h-0">
        {t(`fulfil.stage${cfg.k}` as MessageKey)}
      </Link>
      <ChevronRight aria-hidden className="h-3 w-3" />
      <span className="mono text-[var(--foreground)]">{soNumber ?? "—"}</span>
    </nav>
  );
}
