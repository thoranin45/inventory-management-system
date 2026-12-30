"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { Download, EyeOff, FileText, Minus, Plus, Printer, X } from "lucide-react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";

import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { bffBinary, type BinaryResult } from "@/lib/api/binary";
import { useMediaQuery } from "@/lib/hooks/use-viewport";
import { useT } from "@/lib/i18n/client";
import { loadPdfjs } from "@/lib/pdf/pdfjs";
import { usePrintPdf } from "@/lib/pdf/print";
import { cn } from "@/lib/utils";

/** One document the preview can show: a tab label and the BFF path of its PDF or photo. */
export interface PreviewDoc {
  key: string;
  label: string;
  /** e.g. `/api/bff/invoices/12/pdf` */
  path: string;
  /** Changes when the document changes (a draft's updated_at), so an edited draft is fetched again. */
  version?: string | null;
}

/** From this width the preview sits beside the drawer; narrower screens open it full screen. */
export const PREVIEW_WIDE_QUERY = "(min-width: 1280px)";

/** Zoom steps; 100% = the page at its real size, or the pane's width when the pane is narrower. */
export const PREVIEW_ZOOMS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;
const ZOOM_100 = PREVIEW_ZOOMS.indexOf(1);
/** PDF points to CSS pixels (72 → 96 dpi), as pdf.js's own viewer. */
const CSS_UNITS = 96 / 72;
const PAGE_GUTTER = 48;

const RETRY_ONCE_NOT_AUTH = (failureCount: number, error: unknown) => {
  const kind = (error as { kind?: string })?.kind;
  if (kind === "unauthorized" || kind === "forbidden" || kind === "not_found" || kind === "conflict") return false;
  return failureCount < 1;
};

/** Hides the pane that is open now: one drawer has room for one document beside it. */
let hideOpenPane: (() => void) | null = null;

/**
 * Whether a drawer's document pane is shown, and which document is in it.
 * `key` names the record: another record in the same drawer starts closed.
 */
export function useDocPane(key: string) {
  const [state, setState] = React.useState<{ key: string; phase: "open" | "closing"; doc: string | null } | null>(null);
  const shown = state?.key === key ? state : null;
  const hide = React.useCallback(() => setState((s) => (s ? { ...s, phase: "closing" } : s)), []);
  React.useEffect(
    () => () => {
      if (hideOpenPane === hide) hideOpenPane = null;
    },
    [hide],
  );
  return {
    phase: shown?.phase ?? null,
    open: shown?.phase === "open",
    /** null = the first document */
    doc: shown?.doc ?? null,
    show: (doc: string | null = null) => {
      if (hideOpenPane !== hide) hideOpenPane?.();
      hideOpenPane = hide;
      setState({ key, phase: "open", doc });
    },
    hide,
    // only a pane that is still closing goes away; one opened again meanwhile stays
    gone: () => setState((s) => (s?.phase === "closing" ? null : s)),
  };
}

/**
 * UI pack 3c (board 20): the document itself, beside its detail drawer.
 *
 * Owner, UAT rc.14: the document never opens by itself. The button in the
 * drawer stays where it is and toggles between "View document" and "Hide
 * document". Wide screens (≥1280px) show the pane to the left of the drawer,
 * scrolling on its own; narrower screens open it full screen with its own
 * Close. Hiding plays a short fold into the drawer before the pane goes, and
 * closing the drawer with the document open folds the document away first,
 * then the drawer (CSS in globals.css: `.wc-doc-preview`). A different record
 * in the same drawer starts closed again. Put this where the old "Open PDF"
 * button was: the pane is positioned against the drawer, not its parent. On a
 * page (`OnPage`) it covers the right half of the window instead.
 */
export function DocPreview({ docs, className }: { docs: PreviewDoc[]; className?: string }) {
  const t = useT();
  const paneId = React.useId();
  const pane = useDocPane(docs.map((d) => d.key).join("|"));
  if (docs.length === 0) return null;
  return (
    <>
      <Button
        variant="secondary"
        className={className}
        aria-expanded={pane.open}
        aria-controls={pane.phase ? paneId : undefined}
        onClick={() => (pane.open ? pane.hide() : pane.show())}
      >
        {pane.open ? <EyeOff aria-hidden className="h-4 w-4" /> : <FileText aria-hidden className="h-4 w-4" />}
        {pane.open ? t("preview.hideDoc") : t("preview.show")}
      </Button>
      <DocPane id={paneId} docs={docs} pane={pane} />
    </>
  );
}

const OnPageContext = React.createContext(false);
/** Around the documents of a page that is not a drawer: they slide over the right half of the window. */
export function OnPage({ children }: { children: React.ReactNode }) {
  return <OnPageContext.Provider value={true}>{children}</OnPageContext.Provider>;
}

/** The pane of `useDocPane`: beside the drawer, over half of a page, or full screen; nothing while it is hidden. */
export function DocPane({ id, docs, pane }: { id: string; docs: PreviewDoc[]; pane: ReturnType<typeof useDocPane> }) {
  const wide = useMediaQuery(PREVIEW_WIDE_QUERY);
  const onPage = React.useContext(OnPageContext);
  const { open, hide } = pane;
  React.useEffect(() => {
    if (!onPage || !open) return; // in a drawer, Escape closes the drawer
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) hide();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onPage, open, hide]);
  if (!pane.phase || docs.length === 0) return null;
  const shown = (
    <DocPreviewPane
      id={id}
      docs={docs}
      activeKey={pane.doc}
      onActiveKey={pane.show}
      mode={wide ? "side" : "full"}
      onPage={onPage}
      closing={pane.phase === "closing"}
      onHide={pane.hide}
      onGone={pane.gone}
    />
  );
  return onPage ? createPortal(shown, document.body) : shown;
}

/** Longest closing animation of the pane (globals.css) plus a margin: the pane goes even if no animationend arrives. */
const CLOSE_FALLBACK_MS = 400;

function DocPreviewPane({
  id: paneId,
  docs,
  activeKey,
  onActiveKey,
  mode,
  onPage,
  closing = false,
  onHide,
  onGone,
}: {
  id?: string;
  docs: PreviewDoc[];
  /** The document to show; the first one when it is null or no longer there. */
  activeKey: string | null;
  onActiveKey: (key: string) => void;
  mode: "side" | "full";
  onPage: boolean;
  /** Plays the closing animation, then calls onGone (at once when there is no animation, e.g. reduced motion). */
  closing?: boolean;
  onHide: () => void;
  onGone?: () => void;
}) {
  const t = useT();
  const id = React.useId();
  const sectionRef = React.useRef<HTMLElement>(null);
  const goneRef = React.useRef(onGone);
  React.useEffect(() => {
    goneRef.current = onGone;
  });
  React.useEffect(() => {
    if (!closing) return;
    const el = sectionRef.current;
    const name = el ? window.getComputedStyle(el).animationName : "";
    if (!name || name === "none") {
      goneRef.current?.();
      return;
    }
    // a native listener: React's onAnimationEnd may listen under a vendor-prefixed name
    const onEnd = (event: Event) => {
      if (event.target === el) goneRef.current?.();
    };
    el?.addEventListener("animationend", onEnd);
    const timer = window.setTimeout(() => goneRef.current?.(), CLOSE_FALLBACK_MS);
    return () => {
      el?.removeEventListener("animationend", onEnd);
      window.clearTimeout(timer);
    };
  }, [closing]);
  const active = docs.find((d) => d.key === activeKey) ?? docs[0];
  const [zoomIndex, setZoomIndex] = React.useState(ZOOM_100);
  const zoom = PREVIEW_ZOOMS[zoomIndex];
  const tabRefs = React.useRef<(HTMLButtonElement | null)[]>([]);

  const file = useQuery<BinaryResult>({
    queryKey: ["doc-preview", active.path, active.version ?? ""],
    queryFn: ({ signal }) => bffBinary(active.path, { signal }),
    staleTime: 30_000,
    gcTime: 60_000,
    retry: RETRY_ONCE_NOT_AUTH,
  });
  const blob = file.data?.blob;
  const photo = file.data?.contentType.startsWith("image/") ?? false;
  const filename = file.data?.filename ?? `${active.label}.pdf`;

  const print = usePrintPdf();
  const download = () => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const onTabKey = (event: React.KeyboardEvent, index: number) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + docs.length) % docs.length;
    onActiveKey(docs[next].key);
    tabRefs.current[next]?.focus();
  };

  const tool = "h-8 px-[10px] text-[12px]";
  return (
    <section
      ref={sectionRef}
      id={paneId}
      className="wc-doc-preview"
      data-mode={mode}
      data-place={onPage ? "page" : undefined}
      data-state={closing ? "closed" : "open"}
      aria-label={t("preview.region")}
    >
      <div className="wc-doc-preview-bar">
        <div role="tablist" aria-label={t("preview.tabs")} className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
          {docs.map((doc, index) => {
            const selected = doc.key === active.key;
            return (
              <button
                key={doc.key}
                ref={(el) => {
                  tabRefs.current[index] = el;
                }}
                type="button"
                role="tab"
                id={`${id}-tab-${index}`}
                aria-selected={selected}
                aria-controls={`${id}-panel`}
                tabIndex={selected ? 0 : -1}
                onClick={() => onActiveKey(doc.key)}
                onKeyDown={(event) => onTabKey(event, index)}
                className={cn(
                  "h-8 flex-none whitespace-nowrap rounded-[var(--r-sm)] px-[10px] text-[12.5px] font-semibold focus-visible:outline-2 focus-visible:outline-[var(--focus)]",
                  selected
                    ? "bg-[var(--accent-subtle)] text-[var(--accent)]"
                    : "text-[var(--muted)] hover:bg-[var(--surface-sunken)] hover:text-[var(--foreground)]",
                )}
              >
                {doc.label}
              </button>
            );
          })}
        </div>
        <div className="flex flex-none flex-wrap items-center gap-1">
          <Button
            size="icon"
            variant="secondary"
            aria-label={t("preview.zoomOut")}
            disabled={zoomIndex === 0}
            onClick={() => setZoomIndex((i) => Math.max(0, i - 1))}
          >
            <Minus aria-hidden className="h-4 w-4" />
          </Button>
          <span className="qty w-[46px] text-center text-[12.5px] font-semibold" role="status">
            <span className="sr-only">{t("preview.zoom")} </span>
            {Math.round(zoom * 100)}%
          </span>
          <Button
            size="icon"
            variant="secondary"
            aria-label={t("preview.zoomIn")}
            disabled={zoomIndex === PREVIEW_ZOOMS.length - 1}
            onClick={() => setZoomIndex((i) => Math.min(PREVIEW_ZOOMS.length - 1, i + 1))}
          >
            <Plus aria-hidden className="h-4 w-4" />
          </Button>
          <Button variant="secondary" className={tool} disabled={!blob} onClick={() => blob && print(blob)}>
            <Printer aria-hidden className="h-4 w-4" />
            {t("preview.print")}
          </Button>
          <Button variant="secondary" className={tool} disabled={!blob} onClick={download}>
            <Download aria-hidden className="h-4 w-4" />
            {t("preview.download")}
          </Button>
          {mode === "side" ? (
            <Button size="icon" variant="secondary" aria-label={t("preview.hideDoc")} title={t("preview.hideDoc")} onClick={onHide}>
              <X aria-hidden className="h-4 w-4" />
            </Button>
          ) : (
            <Button variant="secondary" className={tool} onClick={onHide}>
              <X aria-hidden className="h-4 w-4" />
              {t("preview.close")}
            </Button>
          )}
        </div>
      </div>
      <div
        className="wc-doc-preview-scroll"
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-tab-${docs.findIndex((d) => d.key === active.key)}`}
        tabIndex={0}
      >
        {file.isError ? (
          <ErrorState error={file.error} onRetry={() => void file.refetch()} className="m-6" />
        ) : file.data && photo ? (
          <PhotoPage key={active.key} blob={file.data.blob} zoom={zoom} label={active.label} />
        ) : file.data ? (
          <PdfPages key={`${active.key}:${active.version ?? ""}`} blob={file.data.blob} zoom={zoom} label={active.label} />
        ) : (
          <LoadingState label={t("preview.loading")} className="m-6" />
        )}
      </div>
    </section>
  );
}

/** The scroll box's inner width, in 16px steps so a resize does not redraw every pixel. */
function useBoxWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = React.useState(0);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(Math.floor(el.clientWidth / 16) * 16);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** An attached photo: at 100% its real size, or the pane's width when it is wider. */
function PhotoPage({ blob, zoom, label }: { blob: Blob; zoom: number; label: string }) {
  const t = useT();
  const box = React.useRef<HTMLDivElement>(null);
  const image = React.useRef<HTMLImageElement>(null);
  const width = useBoxWidth(box);
  const [natural, setNatural] = React.useState(0);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    const url = URL.createObjectURL(blob);
    if (image.current) image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [blob]);

  const shown = Math.floor(Math.min(natural, width - PAGE_GUTTER) * zoom);
  return (
    <div ref={box} className="wc-doc-pages">
      {failed ? <p className="m-6 text-[13px] text-[var(--muted)]">{t("preview.failed")}</p> : null}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={image}
        alt={label}
        className="wc-doc-page"
        hidden={shown <= 0}
        style={{ width: shown > 0 ? shown : undefined, height: "auto" }}
        onLoad={(event) => setNatural(event.currentTarget.naturalWidth)}
        onError={() => setFailed(true)}
      />
    </div>
  );
}

export function PdfPages({ blob, zoom, label }: { blob: Blob; zoom: number; label: string }) {
  const t = useT();
  const box = React.useRef<HTMLDivElement>(null);
  const width = useBoxWidth(box);
  const [doc, setDoc] = React.useState<PDFDocumentProxy | null>(null);
  const [error, setError] = React.useState<unknown>(null);
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    let cancelled = false;
    let destroy: (() => void) | null = null;
    (async () => {
      const pdfjs = await loadPdfjs();
      const data = new Uint8Array(await blob.arrayBuffer());
      if (cancelled) return;
      // the loading task owns the document: destroying it frees the worker's copy too
      const task = pdfjs.getDocument({ data });
      destroy = () => void task.destroy();
      const loaded = await task.promise;
      if (!cancelled) setDoc(loaded);
    })().catch((e: unknown) => {
      if (!cancelled) setError(e);
    });
    return () => {
      cancelled = true;
      destroy?.();
    };
  }, [blob, attempt]);

  return (
    <div ref={box} className="wc-doc-pages">
      {error ? (
        <div className="m-6 flex flex-col items-center gap-3 text-center text-[13px] text-[var(--muted)]">
          <p>{t("preview.failed")}</p>
          <Button
            variant="secondary"
            onClick={() => {
              setError(null);
              setAttempt((n) => n + 1);
            }}
          >
            {t("preview.retry")}
          </Button>
        </div>
      ) : doc && width > 0 ? (
        Array.from({ length: doc.numPages }, (_, i) => (
          <PdfPage key={i} doc={doc} n={i + 1} zoom={zoom} avail={width - PAGE_GUTTER} label={label} />
        ))
      ) : (
        <LoadingState label={t("preview.loading")} className="m-6" />
      )}
    </div>
  );
}

function PdfPage({
  doc,
  n,
  zoom,
  avail,
  label,
}: {
  doc: PDFDocumentProxy;
  n: number;
  zoom: number;
  avail: number;
  label: string;
}) {
  const t = useT();
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const [size, setSize] = React.useState<{ w: number; h: number } | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    let task: RenderTask | null = null;
    (async () => {
      const page = await doc.getPage(n);
      const canvas = canvasRef.current;
      if (cancelled || !canvas) return;
      const base = page.getViewport({ scale: 1 });
      const fit = avail > 0 ? Math.min(CSS_UNITS, avail / base.width) : CSS_UNITS;
      const viewport = page.getViewport({ scale: fit * zoom });
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      setSize({ w: Math.floor(viewport.width), h: Math.floor(viewport.height) });
      task = page.render({
        canvas,
        viewport,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
      });
      await task.promise;
    })().catch((e: unknown) => {
      // a newer zoom or width cancels the drawing in progress; nothing to report
      if ((e as { name?: string })?.name !== "RenderingCancelledException" && !cancelled) console.warn(e);
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, n, zoom, avail]);

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={t("preview.page", { label, n, total: doc.numPages })}
      className="wc-doc-page"
      // no size until it is known: a canvas is 300 px wide by itself, which stretches a narrow box and then the page in it
      style={{ width: size?.w ?? 0, height: size?.h ?? 0 }}
    />
  );
}

export type PreviewKind = "quotation" | "invoice" | "adjustment" | "billing" | "receipt" | "receiptSlip" | "voucher" | "purchaseOrder";

/** "Invoice INV-2569-0004", or "Invoice draft" before a number is given. */
export function previewLabel(
  t: ReturnType<typeof useT>,
  kind: PreviewKind,
  number: string | null | undefined,
): string {
  return t(`preview.${kind}`, { number: number || t("preview.draft") });
}

/** What changes a document's PDF: an edit (updated_at) or a status change (issue, void). */
export function previewVersion(...parts: (string | null | undefined)[]): string {
  return parts.map((p) => p ?? "").join("|");
}

/** Tabs for the invoices a document points to (receipt allocations, billing lines), each once, at most five. */
export function relatedInvoices(
  t: ReturnType<typeof useT>,
  rows: readonly { invoice_id: number; invoice_number?: string | null }[],
): PreviewDoc[] {
  const seen = new Set<number>();
  const docs: PreviewDoc[] = [];
  for (const row of rows) {
    if (seen.has(row.invoice_id) || docs.length >= 5) continue;
    seen.add(row.invoice_id);
    docs.push({
      key: `inv-${row.invoice_id}`,
      label: previewLabel(t, "invoice", row.invoice_number),
      path: `/api/bff/invoices/${row.invoice_id}/pdf`,
    });
  }
  return docs;
}
