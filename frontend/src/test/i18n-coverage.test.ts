import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Untranslated-string tracking (decision D4). R2 localizes the shell, login,
 * command palette, status chips and shared UI; business screens follow in
 * R4–R6. This ratchet records, per file, how many hard-coded English
 * user-visible strings remain, so no screen is forgotten and none regresses:
 *   - R2-scope files must have none;
 *   - other files may only go down (update the baseline when they do:
 *     UPDATE_I18N_BASELINE=1 npx vitest run src/test/i18n-coverage.test.ts).
 * Heuristic: JSX text starting with a capitalized English word, and English
 * literals in aria-label / placeholder / title / label / heading props.
 */
const SRC = resolve(process.cwd(), "src");
const BASELINE_PATH = resolve(SRC, "test/untranslated-baseline.json");

const R2_SCOPE = [
  "app/login/page.tsx",
  "app/login/login-form.tsx",
  "app/login/login-intro.tsx",
  "components/command-palette.tsx",
  "components/shell/app-shell.tsx",
  "components/shell/breadcrumbs.tsx",
  "components/shell/icon-rail.tsx",
  "components/shell/language-switch.tsx",
  "components/shell/mobile-bottom-nav.tsx",
  "components/shell/more-sheet.tsx",
  "components/shell/sidebar.tsx",
  "components/shell/sidebar-search.tsx",
  "components/shell/theme-toggle.tsx",
  "components/shell/topbar.tsx",
  "components/ui/combobox.tsx",
  "components/ui/data-table.tsx",
  "components/ui/dialog.tsx",
  "components/ui/drawer.tsx",
  "components/ui/filter-strip.tsx",
  "components/ui/search-input.tsx",
  "components/ui/states.tsx",
  "components/ui/status-badge.tsx",
];

// R4 (stock + operational screens and their shared primitives) must have none either.
const R4_SCOPE = [
  "components/ui/date-field.tsx",
  "components/ui/expiry-badge.tsx",
  "components/ui/local-date.tsx",
  "components/ui/lot-chip.tsx",
  "components/ui/quantity-display.tsx",
  "components/ui/review-sheet.tsx",
  "components/ui/step-indicator.tsx",
  "components/ui/stock-triad.tsx",
  "components/products/product-balances.tsx",
  "components/products/product-detail.tsx",
  "components/stock/barcode-lookup-sheet.tsx",
  "components/stock/quantity-entry.tsx",
  "components/stock/stock-detail-pane.tsx",
  "components/stock/stock-in-console.tsx",
  "components/stock/stock-out-console.tsx",
  "components/stock/stock-task-parts.tsx",
  "components/stock/stock-view.tsx",
  "components/stock/task-trail.tsx",
  "components/purchase-orders/receipt-history.tsx",
  "components/purchase-orders/receive-line.tsx",
  "components/purchase-orders/receiving-console.tsx",
  "components/transfers/transfer-receive-line.tsx",
  "components/transfers/transfer-receiving-console.tsx",
  "components/transfers/transfer-route.tsx",
  "components/stock-adjustments/exact-balance-picker.tsx",
  "app/(app)/stock-adjustments/[id]/page.tsx",
  "components/stock-adjustments/request-page.tsx",
  "components/stock-adjustments/request-form.tsx",
  "components/stock-adjustments/request-list.tsx",
];

// R5 (orders, purchasing, fulfilment, shipping and their shared order parts) must have none either.
const R5_SCOPE = [
  "app/(app)/packing/page.tsx",
  "app/(app)/picking/page.tsx",
  "app/(app)/purchase-orders/page.tsx",
  "app/(app)/sales/page.tsx",
  "app/(app)/chat-orders/page.tsx",
  "app/(app)/payment-notices/page.tsx",
  "components/payment-notices/payment-notice-drawer.tsx",
  "components/payment-notices/payment-notices-view.tsx",
  "app/(counter)/counter/page.tsx",
  "app/(counter)/layout.tsx",
  "app/(app)/counter-shifts/page.tsx",
  "components/chat-orders/chat-order-drawer.tsx",
  "components/chat-orders/chat-orders-view.tsx",
  "components/chat-orders/status-badge.tsx",
  "components/counter/approval-form.tsx",
  "components/counter/bill-table.tsx",
  "components/counter/cash-count.tsx",
  "components/counter/counter-view.tsx",
  "components/counter/customer-dialog.tsx",
  "components/counter/discount-dialog.tsx",
  "components/counter/fields.tsx",
  "components/counter/pay-panel.tsx",
  "components/counter/recent-sales.tsx",
  "components/counter/refund-dialog.tsx",
  "components/counter/sale-done.tsx",
  "components/counter/scan-field.tsx",
  "components/counter/shift-dialog.tsx",
  "components/counter/shift-gate.tsx",
  "components/settings/discount-limit-view.tsx",
  "components/settings/settings-home.tsx",
  "components/bank/account-dialog.tsx",
  "components/bank/accounts-view.tsx",
  "components/counter-shifts/shift-drawer.tsx",
  "components/counter-shifts/shift-status.tsx",
  "components/counter-shifts/shifts-view.tsx",
  "components/integrations/api-keys-panel.tsx",
  "components/integrations/dialogs.tsx",
  "components/sales/new-person-dialog.tsx",
  "app/(app)/shipping/page.tsx",
  "app/(app)/sales/[id]/page.tsx",
  "app/(app)/purchase-orders/[id]/page.tsx",
  "app/(app)/quotations/[id]/page.tsx",
  "app/(app)/invoices/[id]/page.tsx",
  "app/(app)/adjustment-notes/[id]/page.tsx",
  "app/(app)/billing-notes/[id]/page.tsx",
  "app/(app)/payment-receipts/[id]/page.tsx",
  "components/quotations/quotation-page.tsx",
  "components/invoices/invoice-page.tsx",
  "components/invoices/invoice-draft-editor.tsx",
  "components/invoices/adjustment-page.tsx",
  "components/invoices/finance-drawers.tsx",
  "components/payments/billing-page.tsx",
  "components/payments/receipt-page.tsx",
  "components/payments/receipt-form.tsx",
  "components/payments/payment-box.tsx",
  "components/payables/bill-page.tsx",
  "components/payables/voucher-page.tsx",
  "components/payables/voucher-form.tsx",
  "app/(app)/journal/[id]/page.tsx",
  "components/gl/entry-page.tsx",
  "components/gl/entry-accounts.tsx",
  "components/gl/reverse-dialog.tsx",
  "components/ui/fold.tsx",
  "components/document-page/finance-page.tsx",
  "components/document-page/documents-table.tsx",
  "components/document-page/doc-trail.tsx",
  "components/document-page/frame.tsx",
  "components/document-page/goods-table.tsx",
  "components/document-page/history.tsx",
  "components/document-page/linked-documents.tsx",
  "components/document-page/status-line.tsx",
  "components/orders/order-action-dialog.tsx",
  "components/purchase-orders/po-dialogs.tsx",
  "components/purchase-orders/purchase-order-page.tsx",
  "components/document-page/parts.tsx",
  "components/sales/sales-dialogs.tsx",
  "components/sales/sales-order-page.tsx",
  "components/orders/order-dialog-parts.tsx",
  "components/orders/order-summary.tsx",
  "components/purchase-orders/create-purchase-order.tsx",
  "components/purchase-orders/purchase-orders-view.tsx",
  "components/sales/order-details.tsx",
  "components/sales/order-payment.tsx",
  "components/sales/sales-order-form.tsx",
  "components/sales/return-form.tsx",
  "components/sales/sales-view.tsx",
  "components/shipping/shipping-view.tsx",
  "components/work/allocation-picker.tsx",
  "components/work/camera-barcode-scanner.tsx",
  "components/work/fulfillment-console.tsx",
  "components/work/print-preview.tsx",
  "components/work/progress-ring.tsx",
  "components/work/scan-panel.tsx",
  "components/work/scan-status.tsx",
  "components/work/work-console-layout.tsx",
  "components/work/work-line.tsx",
  "components/work/work-queue.tsx",
];

// R6 (P6, remaining screens) — batch 1: dashboard, audit, page loading states, error and 404 pages.
const R6_SCOPE = [
  "app/(app)/error.tsx",
  "app/not-found.tsx",
  "components/audit/audit-view.tsx",
  "components/dashboard/dashboard-view.tsx",
  "components/dashboard/expiry-horizon.tsx",
  "components/dashboard/finance-strip.tsx",
  "components/dashboard/inventory-condition.tsx",
  "components/dashboard/kpi-zone.tsx",
  "components/dashboard/quick-actions.tsx",
  "components/dashboard/recent-activity.tsx",
  "components/dashboard/sales-today.tsx",
  "components/ui/signed-quantity.tsx",
  // P6 batch 2. master-data-screen.tsx and delete-confirm.tsx are localized
  // too, but the heuristic counts their TypeScript generics (`=> Promise<…>`)
  // as text, so the baseline ratchet covers them instead.
  "components/master-data/categories-view.tsx",
  "components/master-data/customers-view.tsx",
  "components/master-data/suppliers-view.tsx",
  "components/products/create-product.tsx",
  "components/products/edit-product.tsx",
  "components/products/product-actions.tsx",
  "components/products/product-balances.tsx",
  "components/products/product-codes.tsx",
  "components/products/product-detail.tsx",
  "components/products/product-form-fields.tsx",
  "components/products/product-image.tsx",
  "components/products/products-view.tsx",
  // P6 batch 3
  "components/reports/expired-stock-report.tsx",
  "components/reports/in-transit-report.tsx",
  "components/reports/low-stock-report.tsx",
  "components/reports/mini-bars.tsx",
  "components/reports/movement-history-report.tsx",
  "components/reports/near-expiry-report.tsx",
  "components/reports/operational-stock-report.tsx",
  "components/reports/purchase-orders-report.tsx",
  "components/reports/report-shell.tsx",
  "components/reports/reports-filter-bar.tsx",
  "components/reports/reports-landing.tsx",
  "components/reports/sales-report.tsx",
  "components/reports/transfers-report.tsx",
  // P6 batch 4
  "components/inventory-ledger/ledger-filters.tsx",
  "components/inventory-ledger/ledger-view.tsx",
  "components/transfers/create-transfer.tsx",
  "app/(app)/transfers/[id]/page.tsx",
  "components/transfers/transfer-page.tsx",
  "components/transfers/transfers-view.tsx",
];

// the arrow of a type such as `() => Promise<void>` does not end a tag
const JSX_TEXT = /(?<!=)>\s*([A-Z][a-z]+(?:[ '’&,.:/-]+[A-Za-z]+)*[.…!?]?)\s*</g;
const PROP_TEXT = /\b(?:aria-label|placeholder|title|label|heading|emptyText|ariaLabel)=["{]["`]?([A-Z][a-z]+[^"`}]*)["`]/g;
const ALLOW = /^(?:AKKRATHARA|Ctrl K|Ctrl|Esc|EN|SKU|FEFO|FIFO|ID|OK)$/;

export function englishLiterals(source: string): string[] {
  const found: string[] = [];
  for (const re of [JSX_TEXT, PROP_TEXT]) {
    for (const m of source.matchAll(re)) {
      const text = m[1].trim();
      if (!ALLOW.test(text)) found.push(text);
    }
  }
  return found;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== "test" && name !== "node_modules") out.push(...sourceFiles(full));
    } else if (name.endsWith(".tsx") && !/\.test\.tsx$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

function currentCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of sourceFiles(SRC)) {
    const n = englishLiterals(readFileSync(file, "utf8")).length;
    if (n > 0) counts[relative(SRC, file).replace(/\\/g, "/")] = n;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

describe("untranslated string tracking (D4)", () => {
  const counts = currentCounts();
  if (process.env.UPDATE_I18N_BASELINE === "1") writeFileSync(BASELINE_PATH, JSON.stringify(counts, null, 2) + "\n");
  const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as Record<string, number>;

  it("the heuristic detects JSX text and English props", () => {
    expect(englishLiterals('<p>Something went wrong.</p><input placeholder="Search…" aria-label="Close" />'))
      .toEqual(["Something went wrong.", "Search…", "Close"]);
    expect(englishLiterals('<p>{t("x")}</p><kbd>Ctrl K</kbd>')).toEqual([]);
    expect(englishLiterals("onSave: () => Promise<void>;")).toEqual([]);
  });

  it("R2-scope components contain no hard-coded English", () => {
    for (const file of R2_SCOPE) expect(counts[file] ?? 0, `${file}: ${englishLiterals(readFileSync(join(SRC, file), "utf8"))}`).toBe(0);
  });

  it("R4-scope screens and primitives contain no hard-coded English", () => {
    for (const file of R4_SCOPE) expect(counts[file] ?? 0, `${file}: ${englishLiterals(readFileSync(join(SRC, file), "utf8"))}`).toBe(0);
  });

  it("R5-scope screens and order parts contain no hard-coded English", () => {
    for (const file of R5_SCOPE) expect(counts[file] ?? 0, `${file}: ${englishLiterals(readFileSync(join(SRC, file), "utf8"))}`).toBe(0);
  });

  it("R6-scope screens contain no hard-coded English", () => {
    for (const file of R6_SCOPE) expect(counts[file] ?? 0, `${file}: ${englishLiterals(readFileSync(join(SRC, file), "utf8"))}`).toBe(0);
  });

  it("every app page's loading state is localized", () => {
    const pages = sourceFiles(join(SRC, "app/(app)")).filter((f) => f.endsWith("page.tsx"));
    const offenders = pages.filter((f) => /<LoadingState[^>]*label="/.test(readFileSync(f, "utf8")));
    expect(offenders.map((f) => relative(SRC, f))).toEqual([]);
  });

  it("no file gains untranslated strings beyond the recorded baseline", () => {
    for (const [file, n] of Object.entries(counts)) {
      expect(n, `${file} has ${n} English literals (baseline ${baseline[file] ?? 0})`).toBeLessThanOrEqual(baseline[file] ?? 0);
    }
  });
});

describe("focus visibility (R2.7)", () => {
  // Tailwind 4: outline-none / outline-hidden set --tw-outline-style: none and
  // focus-visible:outline-2 only sets the width, inheriting that "none". A
  // suppressed outline must restore its style on focus, or focus is invisible.
  it("no control suppresses its outline without restoring a solid one on focus", () => {
    const offenders = sourceFiles(SRC).flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .filter(
          (line) =>
            /(^|[\s"'`])outline-(none|hidden)(\s|["'`])/.test(line) &&
            /focus(-visible)?:outline-2/.test(line) &&
            !/focus(-visible)?:outline-solid/.test(line),
        )
        .map((line) => `${relative(SRC, file)}: ${line.trim().slice(0, 60)}`),
    );
    expect(offenders).toEqual([]);
  });
});
