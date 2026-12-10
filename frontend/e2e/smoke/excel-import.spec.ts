import { expect, test, type Page } from "@playwright/test";

import { call, onHand, token } from "./support/api";
import { env, isoDate, STATE, uniq } from "./support/env";
import { xlsx, XLSX_MIME } from "./support/xlsx";

/**
 * Excel import: the admin downloads a template, imports products, then opening
 * stock. A file with one bad row saves nothing; the fixed file imports every row,
 * and the server's balances match the file lot by lot.
 */

async function english(page: Page) {
  await page.context().addCookies([{ name: "akk_lang", value: "en", url: env.baseURL }]);
}

async function upload(page: Page, name: string, rows: (string | number | null)[][]) {
  await page.getByLabel("Choose .xlsx file").or(page.getByLabel("Choose another file"))
    .setInputFiles({ name, mimeType: XLSX_MIME, buffer: xlsx(rows) });
}

async function importAll(page: Page, count: number) {
  await expect(page.getByText(`All ${count} rows are ready to import`)).toBeVisible();
  await page.getByRole("button", { name: `Import ${count} rows` }).click();
  const sheet = page.getByRole("dialog", { name: `Import ${count} rows?` });
  await sheet.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByText(`Imported ${count} rows`)).toBeVisible();
}

test.describe("admin", () => {
  test.use({ storageState: STATE.admin });

  test("imports products, refuses a bad opening-stock file, then imports it fixed", async ({ page }) => {
    const tag = uniq();
    const plain = `E2E-IMP-${tag}-A`;
    const lotted = `E2E-IMP-${tag}-B`;
    await english(page);
    await page.goto("/imports");
    await expect(page.getByRole("heading", { level: 1, name: "Import from Excel" })).toBeVisible();

    // The template downloads through the BFF with the UI language in its name.
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: /Download template/ }).click();
    expect((await download).suggestedFilename()).toBe("ims-import-products-en.xlsx");

    await upload(page, "products.xlsx", [
      ["SKU", "Product name", "Selling price", "Category", "Track lots", "Track expiry"],
      [plain, `E2E import plain ${tag}`, 12.5, `E2E import ${tag}`, null, null],
      [lotted, `E2E import lotted ${tag}`, 40, `E2E import ${tag}`, "Yes", "Yes"],
    ]);
    await importAll(page, 2);

    await page.getByRole("radio", { name: /Opening stock/ }).check();
    const mfg = isoDate(-30);
    const later = isoDate(400);
    const sooner = isoDate(200);
    const header = ["SKU", "Quantity", "Lot number", "Manufacturing date", "Expiry date", "Unit cost"];
    await upload(page, "opening-bad.xlsx", [
      header,
      [plain, 5.5, null, null, null, 8],
      [lotted, 3, "L-1", mfg, later, 30],
      [lotted, 0, "L-2", mfg, sooner, 31],
    ]);
    await expect(page.getByText("1 of 3 rows need fixing")).toBeVisible();
    await expect(page.getByRole("button", { name: "Import 3 rows" })).toBeDisabled();
    await expect(page.getByRole("table").getByText("Must be more than 0")).toBeVisible();

    await upload(page, "opening-fixed.xlsx", [
      header,
      [plain, 5.5, null, null, null, 8],
      [lotted, 3, "L-1", mfg, later, 30],
      [lotted, 2, "L-2", mfg, sooner, 31],
    ]);
    await importAll(page, 3);
    await expect(page.getByText(/The stock ledger shows every quantity/)).toBeVisible();

    const admin = await token(env.admin.username, env.admin.password);
    const products = await call<{ id: number; sku: string }[]>("GET", `/products/search?keyword=E2E-IMP-${tag}`, admin);
    const id = (sku: string) => products.find((p) => p.sku === sku)!.id;
    expect(await onHand(admin, id(plain))).toEqual({ total: 5.5, byLot: {} });
    expect(await onHand(admin, id(lotted))).toEqual({ total: 5, byLot: { "L-1": 3, "L-2": 2 } });

    // Opening stock is one-time: the same file is now refused row by row.
    await upload(page, "opening-again.xlsx", [header, [plain, 1]]);
    await expect(page.getByRole("table").getByText(/already has stock movements/)).toBeVisible();
  });
});

test.describe("warehouse", () => {
  test.use({ storageState: STATE.warehouse });

  test("cannot use the import page", async ({ page }) => {
    await english(page);
    await page.goto("/imports");
    await expect(page.getByText("Only admins can import data.")).toBeVisible();
    await expect(page.getByLabel("Choose .xlsx file")).toHaveCount(0);
  });
});
