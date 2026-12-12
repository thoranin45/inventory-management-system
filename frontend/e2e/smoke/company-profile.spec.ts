import { expect, test, type Page } from "@playwright/test";

import { call, token } from "./support/api";
import { env, STATE, uniq } from "./support/env";

/**
 * UI pack 3b: the admin uploads the company logo (multipart PUT through the
 * BFF, stored in the database, shown again through the BFF) and fills the
 * company and customer addresses as parts, picking areas from the Thai
 * address suggestions. The API prints each address from its parts.
 */
test.use({ storageState: STATE.admin });

// A 2 x 1 PNG (one blue pixel, one transparent).
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGOQjbj2n4GBgQEADVgCS9RnSVQAAAAASUVORK5CYII=",
  "base64",
);

async function english(page: Page) {
  await page.context().addCookies([{ name: "akk_lang", value: "en", url: env.baseURL }]);
}

type Parts = Record<string, string | null>;
/** UI pack 3c: every address part, empty unless given (house no., moo, building, floor, room, soi, road, more details, area). */
const parts = (given: Parts): Parts => ({
  house_no: null, building: null, floor: null, room: null, moo: null, soi: null, road: null, line: null,
  subdistrict: null, district: null, province: null, postal_code: null,
  ...given,
});
type Profile = { address_th: string | null; address_th_parts: Parts | null; logo: { width: number; height: number } | null };

test("company logo and Thai address with area suggestions", async ({ page }) => {
  const admin = await token(env.admin.username, env.admin.password);
  const before = await call<Profile>("GET", "/company-profile", admin);
  await english(page);
  await page.goto("/company-profile");
  await expect(page.getByRole("heading", { level: 1, name: "Company profile" })).toBeVisible();

  // Upload: the browser sends multipart PUT /api/bff/company-profile/logo.
  await page.locator('input[type="file"]').setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: PNG });
  await expect(page.getByText("Logo saved")).toBeVisible();
  const logo = page.getByRole("img", { name: "Company logo" });
  await expect(logo).toBeVisible();
  // The image really loads through the BFF (GET returns the stored PNG).
  await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(2);
  expect((await call<Profile>("GET", "/company-profile", admin)).logo).toMatchObject({ width: 2, height: 1 });

  // Thai address: type the subdistrict, pick the suggestion, the rest fills in.
  const th = page.getByRole("group", { name: "Address (Thai)" });
  const houseNo = uniq();
  await th.getByLabel(/^House no/).fill(houseNo);
  await th.getByLabel(/^Road/).fill("ห้วยแก้ว");
  await th.getByRole("combobox", { name: /^Subdistrict/ }).fill("");
  await th.getByRole("combobox", { name: /^Subdistrict/ }).pressSequentially("สุเทพ");
  // Only this one area matches, so it is the highlighted top option.
  const option = page.getByRole("option", { name: /สุเทพ · เมืองเชียงใหม่ · เชียงใหม่/ });
  await expect(option).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(th.getByLabel(/^Province/)).toHaveValue("เชียงใหม่");
  await expect(th.getByLabel(/^Postal code/)).toHaveValue("50200");
  await expect(th.getByTestId("address-prints-as")).toContainText("ตำบลสุเทพ อำเภอเมืองเชียงใหม่ จังหวัดเชียงใหม่ 50200");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Company profile saved")).toBeVisible();

  const saved = await call<Profile>("GET", "/company-profile", admin);
  expect(saved.address_th).toBe(`${houseNo} ถนนห้วยแก้ว ตำบลสุเทพ อำเภอเมืองเชียงใหม่ จังหวัดเชียงใหม่ 50200`);
  expect(saved.address_th_parts).toEqual(
    parts({
      house_no: houseNo,
      road: "ห้วยแก้ว",
      subdistrict: "สุเทพ",
      district: "เมืองเชียงใหม่",
      province: "เชียงใหม่",
      postal_code: "50200",
    }),
  );

  // Remove the logo again (DELETE through the BFF) and put the address back.
  await page.getByRole("button", { name: "Remove logo" }).click();
  await expect(page.getByText("Logo removed")).toBeVisible();
  await expect(page.getByText(/No logo yet/)).toBeVisible();
  if (!before.logo) expect((await call<Profile>("GET", "/company-profile", admin)).logo).toBeNull();
  const now = await call<Record<string, unknown>>("GET", "/company-profile", admin);
  const keep = ["legal_name_th", "legal_name_en", "tax_id", "branch_code", "address_en", "phone", "email",
    "vat_registered", "vat_rate", "prices_include_vat", "default_credit_days"];
  await call("PUT", "/company-profile", admin, {
    ...Object.fromEntries(keep.map((k) => [k, now[k]])),
    address_th_parts: before.address_th_parts,
  });
});

test("a customer's address is saved from a postal code suggestion", async ({ page }) => {
  const admin = await token(env.admin.username, env.admin.password);
  const name = `E2E address ${uniq()}`;
  await english(page);
  await page.goto("/customers");
  await page.getByRole("button", { name: /New customer/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/^Customer name/).fill(name);
  const address = dialog.getByRole("group", { name: /^Address/ });
  await address.getByLabel(/^House no/).fill("1");
  await address.getByLabel(/^Road/).fill("สุขุมวิท");
  await address.getByRole("combobox", { name: /^Postal code/ }).pressSequentially("10110");
  await page.getByRole("option", { name: /^คลองเตย · คลองเตย · กรุงเทพมหานคร/ }).click();
  await expect(address.getByTestId("address-prints-as")).toContainText("1 ถนนสุขุมวิท แขวงคลองเตย เขตคลองเตย กรุงเทพมหานคร 10110");
  await dialog.getByRole("button", { name: /Create customer/ }).click();
  await expect(dialog).toBeHidden();

  const found = await call<{ items: { customer_name: string; address: string; address_parts: Parts }[] }>(
    "GET",
    `/customers?search=${encodeURIComponent(name)}`,
    admin,
  );
  const customer = found.items.find((c) => c.customer_name === name)!;
  expect(customer.address).toBe("1 ถนนสุขุมวิท แขวงคลองเตย เขตคลองเตย กรุงเทพมหานคร 10110");
  expect(customer.address_parts).toEqual(
    parts({
      house_no: "1",
      road: "สุขุมวิท",
      subdistrict: "คลองเตย",
      district: "คลองเตย",
      province: "กรุงเทพมหานคร",
      postal_code: "10110",
    }),
  );
});
