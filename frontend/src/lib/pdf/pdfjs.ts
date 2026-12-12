"use client";

/**
 * UI pack 3c: pdf.js (Mozilla, Apache-2.0, npm `pdfjs-dist`, pinned) draws our
 * own PDFs onto canvases for the document preview. The API sends
 * X-Frame-Options: DENY, so a PDF cannot be shown in an <iframe> on the page.
 *
 * Loaded on first use only (a separate chunk), so pages that never preview a
 * document do not download it. The parser runs in a module worker, off the
 * main thread.
 */
type PdfjsModule = typeof import("pdfjs-dist");

let loading: Promise<PdfjsModule> | null = null;

export function loadPdfjs(): Promise<PdfjsModule> {
  loading ??= import("pdfjs-dist")
    .then((pdfjs) => {
      if (!pdfjs.GlobalWorkerOptions.workerPort && typeof Worker !== "undefined") {
        pdfjs.GlobalWorkerOptions.workerPort = new Worker(
          new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url),
          { type: "module" },
        );
      }
      return pdfjs;
    })
    .catch((error: unknown) => {
      loading = null; // a failed chunk load can be retried
      throw error;
    });
  return loading;
}
