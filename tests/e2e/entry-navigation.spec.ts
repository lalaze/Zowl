import { expect, test, type Page } from "@playwright/test";

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill("e2e@zowl.local");
  await page.getByLabel("Password", { exact: true }).fill("zowl-e2e-password");
  await page.getByRole("button", { name: "Open Zowl" }).click();
  await expect(page).toHaveURL(/\/$/u);
}

for (const [label, destination] of [
  ["Recognize screenshots", "/imports/screenshots"],
  ["Import & history", "/imports"],
]) {
  test(`protects unfinished manual entry before opening ${label}`, async ({ page }) => {
    await login(page);
    await page.goto("/transactions/new");
    await page.getByLabel("Amount").fill("23.45");
    let prompts = 0;
    page.once("dialog", async (dialog) => {
      prompts += 1;
      expect(dialog.message()).toBe("Discard unfinished changes?");
      await dialog.dismiss();
    });
    await page.getByRole("link", { name: label }).click();
    expect(prompts).toBe(1);
    await expect(page).toHaveURL(/\/transactions\/new$/u);
    await expect(page.getByLabel("Amount")).toHaveValue("23.45");

    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("link", { name: label }).click();
    await expect(page).toHaveURL((url) => url.pathname === destination);

    await page.goto("/transactions/new");
    page.once("dialog", async (dialog) => {
      prompts += 1;
      await dialog.dismiss();
    });
    await page.getByRole("link", { name: label }).click();
    await expect(page).toHaveURL((url) => url.pathname === destination);
    expect(prompts).toBe(1);
  });
}

test("asks before discarding edits and keeps the draft when declined", async ({ page }) => {
  await login(page);
  await page.goto("/transactions");
  await page.locator("section a[href^='/transactions/']").first().click();
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  const description = page.getByLabel("Transaction description");
  await description.fill("Keep this draft");
  const cancel = page.getByText("Cancel", { exact: true });
  const prompts: string[] = [];
  page.once("dialog", (dialog) => {
    prompts.push(dialog.message());
    return dialog.dismiss();
  });
  await cancel.click();
  expect(prompts).toEqual(["Discard unfinished changes?"]);
  await expect(description).toHaveValue("Keep this draft");
  page.once("dialog", (dialog) => dialog.accept());
  await cancel.click();
  await expect(page.getByRole("heading", { name: "Transaction details" })).toBeVisible();
});
