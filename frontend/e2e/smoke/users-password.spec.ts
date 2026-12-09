import { expect, test, type Page } from "@playwright/test";

import { env, STATE, uniq } from "./support/env";

/**
 * Go-live G2: an admin adds a user with a temporary password; that user must
 * choose their own password at first sign-in before any page opens, and the
 * new password is the one that works afterwards.
 */
test.use({ storageState: STATE.admin });

async function signIn(page: Page, username: string, password: string) {
  await page.context().addCookies([{ name: "akk_lang", value: "en", url: env.baseURL }]);
  await page.goto("/login");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test("a new user must replace the temporary password at first sign-in", async ({ page, browser }) => {
  const username = `e2e.user.${uniq().toLowerCase()}`;
  const temporary = "e2e-temp-pass-1";
  const chosen = "e2e-chosen-pass-2";

  // Admin adds the user from the Users page.
  await page.context().addCookies([{ name: "akk_lang", value: "en", url: env.baseURL }]);
  await page.goto("/users");
  await expect(page.getByRole("heading", { level: 1, name: "Users" })).toBeVisible();
  await page.getByRole("button", { name: "Add user" }).click();
  const dialog = page.getByRole("dialog", { name: "Add user" });
  await dialog.getByLabel("Username").fill(username);
  await dialog.getByLabel("Temporary password").fill(temporary);
  await expect(dialog.getByRole("checkbox", { name: /Ask for a new password/ })).toBeChecked();
  await dialog.getByRole("button", { name: "Add user" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(username, { exact: true })).toBeVisible();

  // The new user signs in with the temporary password and is held on the
  // change-password page; other pages send them back there.
  const userContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const userPage = await userContext.newPage();
  try {
    await signIn(userPage, username, temporary);
    await expect(userPage).toHaveURL(/\/change-password/);
    await expect(userPage.getByRole("heading", { name: "Choose your own password" })).toBeVisible();
    await userPage.goto("/stock");
    await expect(userPage).toHaveURL(/\/change-password/);

    await userPage.getByLabel("Temporary password", { exact: true }).fill(temporary);
    await userPage.getByLabel("New password", { exact: true }).fill(chosen);
    await userPage.getByLabel("Type the new password again", { exact: true }).fill(chosen);
    await userPage.getByRole("button", { name: "Change password" }).click();
    await expect(userPage).toHaveURL(/\/dashboard/);

    // Sign out from the account menu, then the chosen password works and the
    // temporary one no longer does.
    await userPage.getByRole("button", { name: new RegExp(`Signed in as ${username}`) }).click();
    await userPage.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(userPage).toHaveURL(/\/login/);

    await signIn(userPage, username, temporary);
    await expect(userPage.getByRole("alert").filter({ hasText: "Invalid username or password" })).toBeVisible();

    await signIn(userPage, username, chosen);
    await expect(userPage).toHaveURL(/\/dashboard/);
  } finally {
    await userContext.close();
  }
});
