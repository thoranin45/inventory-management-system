import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { importPreviewSchema, type ImportColumn } from "@/lib/api/schemas/imports";
import { LanguageProvider } from "@/lib/i18n/client";
import type { Locale } from "@/lib/i18n/config";
import { DICTIONARIES, translate, type MessageKey, type MessageVars } from "@/lib/i18n/translate";

let role = "admin";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/imports",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { role } }) }));
const exportRun = vi.fn();
vi.mock("@/lib/query/reports", () => ({ useReportExport: () => ({ running: false, run: exportRun }) }));

import { cellText, problemText, shownColumns } from "./import-copy";
import { ImportView } from "./import-view";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const PRODUCT_COLUMNS: ImportColumn[] = [
  { key: "sku", th: "SKU", en: "SKU", kind: "text", required: true },
  { key: "product_name", th: "ชื่อสินค้า", en: "Product name", kind: "text", required: true },
  { key: "price", th: "ราคาขาย", en: "Selling price", kind: "money", required: true },
  { key: "track_batch", th: "ติดตามล็อต", en: "Track lots", kind: "bool", required: false },
];

function preview(over: Record<string, unknown> = {}) {
  return {
    kind: "products",
    columns: PRODUCT_COLUMNS,
    file_problem: null,
    total_rows: 2,
    ok_rows: 2,
    error_rows: 0,
    rows: [
      { row: 2, ok: true, values: { sku: "A-1", product_name: "Water", price: "12.50", track_batch: false }, problems: [] },
      { row: 3, ok: true, values: { sku: "A-2", product_name: "Milk", price: "45.00", track_batch: true }, problems: [] },
    ],
    rows_truncated: false,
    summary: { new_categories: ["Drinks"], lot_tracked: 1, expiry_tracked: 0 },
    can_import: true,
    ...over,
  };
}

const BAD_ROWS = {
  ok_rows: 1,
  error_rows: 1,
  can_import: false,
  rows: [
    { row: 2, ok: true, values: { sku: "A-1", product_name: "Water", price: "12.50", track_batch: false }, problems: [] },
    {
      row: 3, ok: false, values: { sku: "A-1", product_name: null, price: null, track_batch: false }, typed: { price: "abc" },
      problems: [
        { code: "duplicate_in_file", column: "sku", params: { row: 2 }, message: "Same as row 2" },
        { code: "required", column: "product_name", params: {}, message: "Required" },
      ],
    },
  ],
};

type Reply = { status: number; body: unknown };
let replies: Reply[] = [];
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => {
  const next = replies.shift() ?? { status: 500, body: { success: false, message: "no reply queued" } };
  return new Response(JSON.stringify(next.body), {
    status: next.status,
    headers: { "content-type": "application/json" },
  });
});

function ok(data: unknown): Reply {
  return { status: 200, body: { success: true, message: "ok", data } };
}

function renderView(locale: Locale = "en") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <LanguageProvider initialLocale={locale}>
      <QueryClientProvider client={qc}>
        <ImportView />
      </QueryClientProvider>
    </LanguageProvider>,
  );
}

const xlsx = (name = "data.xlsx") => new File(["PK fake"], name, { type: XLSX });

async function chooseFile(label = "Choose .xlsx file") {
  await userEvent.upload(screen.getByLabelText(label), xlsx());
}

beforeEach(() => {
  role = "admin";
  replies = [];
  fetchMock.mockClear();
  exportRun.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("separate address columns", () => {
  const columns: ImportColumn[] = [
    { key: "supplier_name", th: "ชื่อผู้จำหน่าย", en: "Supplier name", kind: "text", required: true },
    { key: "address", th: "ที่อยู่", en: "Address", kind: "text", required: false },
    { key: "address_house_no", th: "เลขที่", en: "House no.", kind: "part", required: false, part_of: "address" },
    { key: "address_postal_code", th: "รหัสไปรษณีย์", en: "Postal code", kind: "postal", required: false, part_of: "address" },
  ];
  const row = (problems: { code: string; column: string; params: Record<string, unknown>; message: string }[]) =>
    ({ row: 2, ok: !problems.length, values: {}, typed: {}, problems });

  it("shows the printed address, and a separate column only when it needs fixing", () => {
    expect(shownColumns(columns, [row([])]).map((c) => c.key)).toEqual(["supplier_name", "address"]);
    const bad = row([{ code: "invalid_postal_code", column: "address_postal_code", params: {}, message: "x" }]);
    expect(shownColumns(columns, [row([]), bad]).map((c) => c.key))
      .toEqual(["supplier_name", "address", "address_postal_code"]);
  });

  it("shows the columns of packs and cartons once a row uses them", () => {
    const units: ImportColumn[] = [
      { key: "sku", th: "SKU", en: "SKU", kind: "text", required: true },
      { key: "brand", th: "ยี่ห้อ", en: "Brand", kind: "text", required: false },
      { key: "unit1", th: "หน่วยใหญ่ 1", en: "Bigger unit 1", kind: "text", required: false },
      { key: "unit1_factor", th: "หน่วยใหญ่ 1 มีกี่หน่วยนับ", en: "Bigger unit 1 holds", kind: "qty", required: false },
      { key: "unit1_price", th: "ราคาขายหน่วยใหญ่ 1", en: "Bigger unit 1 price", kind: "money", required: false },
    ];
    const none = { ...row([]), values: { sku: "A-1", brand: null, unit1: null, unit1_factor: null, unit1_price: null } };
    expect(shownColumns(units, [none]).map((c) => c.key)).toEqual(["sku", "brand"]);
    const carton = { ...none, values: { ...none.values, unit1: "ลัง", unit1_factor: "12.000" } };
    expect(shownColumns(units, [none, carton]).map((c) => c.key)).toEqual(["sku", "brand", "unit1", "unit1_factor"]);
  });
});

describe("import page", () => {
  it("is for admins only", () => {
    role = "warehouse";
    renderView();
    expect(screen.getByText("Only admins can import data.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Choose .xlsx file")).toBeNull();
  });

  it("downloads the template of the chosen type", async () => {
    renderView();
    await userEvent.click(screen.getByRole("radio", { name: /Opening stock/ }));
    await userEvent.click(screen.getByRole("button", { name: /Download template/ }));
    expect(exportRun).toHaveBeenCalledWith("/api/bff/imports/opening_stock/template");
  });

  it("checks the file, lists rows to fix and keeps Import disabled", async () => {
    replies = [ok(preview(BAD_ROWS))];
    renderView();
    await chooseFile();
    expect(await screen.findByText("1 of 2 rows need fixing")).toBeInTheDocument();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/bff/imports/products/preview");
    expect(init?.method).toBe("POST");
    expect((init?.body as FormData).get("file")).toBeInstanceOf(File);
    expect(screen.getByRole("button", { name: "Import 2 rows" })).toBeDisabled();

    const table = screen.getByRole("table");
    const bad = within(table).getByRole("row", { name: /^3/ });
    expect(within(bad).getByText("Same as row 2")).toBeInTheDocument();
    expect(within(bad).getByText("Required")).toBeInTheDocument();
    expect(within(bad).getByText("abc")).toBeInTheDocument(); // what was typed in the unreadable price
    // only rows with problems by default; untick to see every row
    expect(within(table).queryByRole("row", { name: /^2 / })).toBeNull();
    await userEvent.click(screen.getByRole("checkbox", { name: "Only rows with problems" }));
    expect(within(table).getByRole("row", { name: /^2 / })).toBeInTheDocument();
  });

  it("imports after review with one Idempotency-Key and links to the records", async () => {
    replies = [
      ok(preview()),
      ok({ kind: "products", import_ref: "IMP-20261210-ABC123", created: 2, summary: {}, replayed: false }),
    ];
    renderView();
    await chooseFile();
    expect(await screen.findByText("All 2 rows are ready to import")).toBeInTheDocument();
    expect(screen.getAllByText("New categories to create: Drinks").length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole("button", { name: "Import 2 rows" }));
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByText("Import 2 rows?")).toBeInTheDocument();
    expect(within(sheet).getByText("data.xlsx")).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole("button", { name: "Import" }));

    expect(await screen.findByText("Imported 2 rows")).toBeInTheDocument();
    expect(screen.getByText(/IMP-20261210-ABC123/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View products" })).toHaveAttribute("href", "/products");
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe("/api/bff/imports/products/commit");
    const key = (init?.headers as Record<string, string>)["Idempotency-Key"];
    expect(key).toMatch(/^imp-[A-Za-z0-9-]+$/);

    await userEvent.click(screen.getByRole("button", { name: "Import another file" }));
    expect(screen.queryByText("Imported 2 rows")).toBeNull();
    expect(screen.getByLabelText("Choose .xlsx file")).toBeInTheDocument();
  });

  it("says when the same file was already imported", async () => {
    replies = [
      ok(preview()),
      ok({ kind: "products", import_ref: "IMP-1", created: 2, summary: {}, replayed: true }),
    ];
    renderView();
    await chooseFile();
    await userEvent.click(await screen.findByRole("button", { name: "Import 2 rows" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Import" }));
    expect(await screen.findByText("This file was already imported")).toBeInTheDocument();
  });

  it("on a 409 saves nothing, checks the file again and uses a new key next time", async () => {
    replies = [
      ok(preview()),
      { status: 409, body: { success: false, message: "1 row(s) have problems; nothing was saved." } },
      ok(preview(BAD_ROWS)),
    ];
    renderView();
    await chooseFile();
    await userEvent.click(await screen.findByRole("button", { name: "Import 2 rows" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Import" }));
    expect(await screen.findByText(/The data changed after the check/)).toBeInTheDocument();
    expect(await screen.findByText("1 of 2 rows need fixing")).toBeInTheDocument();
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      "/api/bff/imports/products/preview",
      "/api/bff/imports/products/commit",
      "/api/bff/imports/products/preview",
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows other commit failures inside the review sheet", async () => {
    replies = [ok(preview()), { status: 500, body: { success: false, message: "Internal server error" } }];
    renderView();
    await chooseFile();
    await userEvent.click(await screen.findByRole("button", { name: "Import 2 rows" }));
    const sheet = await screen.findByRole("dialog");
    await userEvent.click(within(sheet).getByRole("button", { name: "Import" }));
    expect(await within(sheet).findByText("The import failed and nothing was saved.")).toBeInTheDocument();
  });

  it("explains a file problem in Thai with the template's column names", async () => {
    replies = [ok(preview({
      file_problem: { code: "missing_columns", column: null, params: { columns: "sku, price", keys: ["sku", "price"] },
        message: "Required columns are missing: sku, price" },
      total_rows: 0, ok_rows: 0, rows: [], can_import: false, summary: {},
    }))];
    renderView("th");
    expect(screen.getByRole("radio", { name: /^สินค้า/ })).toBeChecked();
    await chooseFile("เลือกไฟล์ .xlsx");
    expect(await screen.findByText("นำเข้าไฟล์นี้ไม่ได้")).toBeInTheDocument();
    expect(screen.getByText("ไม่พบคอลัมน์ที่ต้องมี: SKU, ราคาขาย")).toBeInTheDocument();
  });

  it("shows phones one card per row with its problems", async () => {
    replies = [ok(preview(BAD_ROWS))];
    renderView();
    await chooseFile();
    await screen.findByText("1 of 2 rows need fixing");
    const card = screen.getByText("Row 3").closest("li")!;
    expect(within(card).getByText("Same as row 2")).toBeInTheDocument();
    expect(within(card).getByText("Product name")).toBeInTheDocument();
  });
});

describe("import copy", () => {
  const en = (k: MessageKey, v?: MessageVars) => translate(DICTIONARIES.en, k, v);
  const th = (k: MessageKey, v?: MessageVars) => translate(DICTIONARIES.th, k, v);

  it("every server problem code has Thai and English text", () => {
    const codes = [
      "empty_file", "too_large", "not_xlsx", "no_header", "missing_columns", "duplicate_columns", "no_rows",
      "too_many_rows", "required", "too_long", "invalid_number", "too_many_decimals", "must_be_positive",
      "must_not_be_negative", "too_big", "out_of_range", "not_whole_number", "invalid_date", "invalid_bool",
      "invalid_email", "invalid_tax_id", "invalid_branch_code", "duplicate_in_file", "exists",
      "expiry_requires_batch", "product_not_found", "product_inactive", "product_has_stock", "lot_required",
      "lot_not_allowed", "dates_required", "dates_pair", "expiry_before_mfg", "location_pair",
      "warehouse_not_found", "location_not_found", "storage_not_usable", "invalid",
    ];
    for (const code of codes) {
      const problem = { code, column: null, params: { max: 3, row: 4, places: 2, min: 0, max_mb: 5, columns: "sku" }, message: "x" };
      expect(problemText(th, problem, [], "th"), code).not.toBe(problemText(en, problem, [], "en"));
      expect(problemText(en, problem, [], "en"), code).not.toMatch(/\{\w+\}/);
    }
  });

  it("falls back to the server's English for an unknown code", () => {
    const problem = { code: "brand_new_rule", column: "sku", params: {}, message: "Something new" };
    expect(problemText(th, problem, [], "th")).toBe("Something new");
  });

  it("formats cells like the rest of the app", () => {
    const col = (kind: string): ImportColumn => ({ key: "k", th: "k", en: "k", kind, required: false });
    expect(cellText(en, col("bool"), true, "en")).toBe("Yes");
    expect(cellText(th, col("bool"), false, "th")).toBe("ไม่ใช่");
    expect(cellText(th, col("customer_type"), "INDIVIDUAL", "th")).toBe("บุคคลธรรมดา");
    expect(cellText(en, col("customer_type"), "JURISTIC", "en")).toBe("Company");
    expect(cellText(en, col("date"), "2026-12-31", "en")).toBe("31/12/2026");
    expect(cellText(th, col("date"), "2026-12-31", "th")).toContain("2569");
    expect(cellText(en, col("qty"), "1234.5", "en")).toBe("1,234.500");
    expect(cellText(en, col("money"), "12.5", "en")).toBe("฿12.50");
    expect(cellText(en, col("text"), null, "en")).toBe("—");
    expect(cellText(en, col("days"), 30, "en")).toBe("30");
  });

  it("parses the backend preview shape", () => {
    expect(importPreviewSchema.parse(preview()).rows[1].values.track_batch).toBe(true);
  });
});
