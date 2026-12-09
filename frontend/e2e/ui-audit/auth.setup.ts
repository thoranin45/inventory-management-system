/**
 * Signs the audit user in THROUGH THE LOGIN PAGE once and saves the session,
 * so every audited page starts signed in. Read-only: it never creates users.
 */
import { expect, test as setup } from "@playwright/test";

import { BASE_URL, STATE_FILE, credentials } from "./support/settings";

setup("sign in the audit user", async ({ page }) => {
  const user = credentials();
  await page.context().addCookies([{ name: "akk_lang", value: "en", url: BASE_URL }]);
  await page.goto("/login");
  await page.getByLabel("Username").fill(user.username);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  await page.context().storageState({ path: STATE_FILE });
});
