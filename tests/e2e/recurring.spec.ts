import { expect, test } from "@playwright/test";

test("posts a fixed expense due today to activity", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("e2e@zowl.local");
  await page.getByLabel("Password", { exact: true }).fill("zowl-e2e-password");
  await page.getByRole("button", { name: "Open Zowl" }).click();
  await expect(page).toHaveURL(/\/$/u);
  await page.goto("/recurring");
  await page.getByRole("button", { name: "Add fixed expense" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Paper kite club");
  await dialog.getByLabel("Amount (CNY)").fill("17.63");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Awaiting confirmation · 1")).toBeVisible();
  await page.getByRole("button", { name: "Confirm and post" }).click();
  await expect(page.getByText("Awaiting confirmation · 0")).toBeVisible();
  await page.goto("/transactions");
  await expect(page.getByText("Paper kite club", { exact: true }).first()).toBeVisible();
});
