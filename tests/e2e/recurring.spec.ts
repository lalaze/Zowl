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
  const amount = dialog.getByLabel("Amount (CNY)");
  await amount.fill(".5");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toContainText("0.50");
  await amount.fill("17.63");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Awaiting confirmation · 1")).toBeVisible();
  const pendingAmount = page.getByLabel("Amount (CNY)");
  await pendingAmount.fill("1e2");
  await page.getByRole("button", { name: "Confirm and post" }).click();
  await expect(page.locator("form").getByRole("alert")).toContainText("0.50");
  await pendingAmount.fill("17.63");
  await page.getByRole("button", { name: "Confirm and post" }).click();
  await expect(page.getByText("Awaiting confirmation · 0")).toBeVisible();
  await page.goto("/transactions");
  await expect(page.getByText("Paper kite club", { exact: true }).first()).toBeVisible();
});

test("asks about a posted payment of the amount the user entered", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("e2e@zowl.local");
  await page.getByLabel("Password", { exact: true }).fill("zowl-e2e-password");
  await page.getByRole("button", { name: "Open Zowl" }).click();
  await expect(page).toHaveURL(/\/$/u);
  const posted = await page.request.post("/api/transactions", {
    data: {
      type: "expense", amount: "20.00", currency: "CNY", merchantName: "Paper lantern club",
      description: null, categoryId: null, paymentMethod: null,
      transactionTime: new Date(Date.now() - 86400_000).toISOString(),
      confirmation: { id: "e2e-recurring-actual-amount", version: 1 },
    },
  });
  expect(posted.ok()).toBe(true);
  await page.goto("/recurring");
  await page.getByRole("button", { name: "Add fixed expense" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Lantern club");
  await dialog.getByLabel("Payee").fill("Paper lantern club");
  await dialog.getByLabel("Amount (CNY)").fill("18.70");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Awaiting confirmation · 1")).toBeVisible();
  await page.getByLabel("Amount (CNY)").fill("20.00");
  await page.getByRole("button", { name: "Confirm and post" }).click();
  await expect(page.getByText("Review the updated expense and try again")).toBeVisible();
  await expect(page.getByText(/Paper lantern club · .*20\.00/u)).toBeVisible();
  await expect(page.getByLabel("Amount (CNY)")).toHaveValue("20.00");
  await expect(page.getByRole("button", { name: "Record separately" })).toBeVisible();
  await page.getByRole("button", { name: "This one" }).click();
  await expect(page.getByText("Awaiting confirmation · 0")).toBeVisible();
});
