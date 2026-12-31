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

test.describe("Shanghai ledger in a Los Angeles browser", () => {
  test.use({ timezoneId: "America/Los_Angeles" });

  test("keeps the selected ledger day across posting, filtering and editing", async ({ page }) => {
    await login(page);
    await page.goto("/transactions/new");
    const merchant = `Year boundary ${Date.now()}`;
    await page.getByLabel("Amount").fill("16.21");
    await page.getByRole("button", { name: "Add more details" }).click();
    await page.getByLabel("Merchant name").fill(merchant);
    await page.getByLabel("Transaction time").fill("2025-12-31T23:30");
    await page.getByRole("button", { name: "Confirm and post" }).click();
    await expect(page.getByRole("heading", { name: merchant })).toBeVisible();
    const endpoint = `/api${new URL(page.url()).pathname}`;
    const result = await page.request.get(endpoint);
    expect((await result.json()).data.transactionTime).toBe("2025-12-31T15:30:00.000Z");
    await expect(page.getByText("Dec 31, 2025, 23:30")).toBeVisible();

    await page.goto("/transactions?dateFrom=2025-12-31&dateTo=2025-12-31");
    await page.getByRole("link", { name: new RegExp(merchant) }).click();
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    const time = page.getByLabel("Transaction time");
    await expect(time).toHaveValue("2025-12-31T23:30");
    await time.fill("2026-01-01T00:05");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Jan 1, 2026, 00:05")).toBeVisible();
    await page.goto("/transactions?dateFrom=2026-01-01&dateTo=2026-01-01");
    const group = page.locator("section").filter({ hasText: merchant });
    await expect(group.getByRole("heading")).toContainText("January 1");
    await expect(group.getByRole("link", { name: new RegExp(merchant) })).toContainText("Jan 1, 00:05");
  });
});

test("returns to the filtered page and edited row after saving", async ({ page }) => {
  await login(page);
  await page.goto("/transactions?type=expense&limit=1");
  await page.getByRole("link", { name: "Next", exact: true }).click();
  await expect(page).toHaveURL(/page=2/u);
  const list = page.url();
  await page.locator("section a[href^='/transactions/']").first().click();
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.getByLabel("Transaction description").fill("Filtered row edit");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByRole("link", { name: "Back to transactions" }).click();
  await expect(page).toHaveURL((url) => url.href.split("#")[0] === list);
  await expect(page.getByText(/Filtered row edit/u)).toBeInViewport();
});

test("keeps quick entry usable after an unexpected posting response", async ({ page }) => {
  await login(page);
  await page.goto("/transactions");
  await page.getByRole("button", { name: "Add transaction" }).click();
  await page.getByLabel("Amount").fill("9.35");
  const post = page.getByRole("button", { name: "Confirm and post" });
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  for (const json of [null, { data: { id: "" } }, { data: { id: "bad", postingConfirmation: {} } }]) {
    await page.route("/api/transactions", (route) => route.fulfill({ json }), { times: 1 });
    await post.click();
    await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
    await expect(page.getByLabel("Amount")).toHaveValue("9.35");
    await expect(post).toBeEnabled();
  }
  expect(errors).toEqual([]);
});

test("locks the submitted draft until a slow post settles", async ({ page }) => {
  await login(page);
  await page.goto("/transactions/new");
  const amount = page.getByLabel("Amount");
  await amount.fill("42.30");
  const { promise, resolve } = Promise.withResolvers<void>();
  await page.route("/api/transactions", async (route) => {
    await promise;
    await route.abort();
  });
  await page.getByRole("button", { name: "Confirm and post" }).click();
  try {
    await expect(page.getByRole("button", { name: "Posting…" })).toBeDisabled();
    expect(await amount.isEditable()).toBe(false);
    await expect(page.getByLabel("Keep open to post another")).toBeDisabled();
  } finally {
    resolve();
  }
  await expect(amount).toBeEditable();
  await expect(amount).toHaveValue("42.30");
});

test("can retry login with the same credentials after losing the connection", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("e2e@zowl.local");
  await page.getByLabel("Password", { exact: true }).fill("zowl-e2e-password");
  await page.route("/api/auth/login", (route) => route.abort(), { times: 1 });
  const submit = page.getByRole("button", { name: "Open Zowl" });
  await submit.click();
  await expect(page.getByRole("alert").filter({ hasText: "Network connection failed" })).toBeVisible();
  await submit.click();
  await expect(page).toHaveURL(/\/$/u);
});

test("Enter during Chinese composition does not submit the transaction", async ({ page }) => {
  await login(page);
  await page.goto("/transactions/new");
  await page.getByLabel("Amount").fill("11.45");
  await page.getByRole("button", { name: "Add more details" }).click();
  const merchant = page.getByLabel("Merchant name");
  await merchant.focus();
  const session = await page.context().newCDPSession(page);
  await session.send("Input.imeSetComposition", { text: "咖啡", selectionStart: 2, selectionEnd: 2 });
  await page.evaluate(() => {
    document.addEventListener("submit", (event) => {
      event.preventDefault();
      event.stopPropagation();
      document.body.dataset.submitted = "yes";
    }, true);
  });
  await page.keyboard.press("Enter");
  expect(await page.locator("body").getAttribute("data-submitted")).toBeNull();
  await session.send("Input.insertText", { text: "咖啡" });
  await expect(merchant).toHaveValue("咖啡");
  await page.keyboard.press("Enter");
  await expect(page.locator("body")).toHaveAttribute("data-submitted", "yes");
});

test("Safari's Enter after composition ends does not submit the transaction", async ({ page }) => {
  await login(page);
  await page.goto("/transactions/new");
  await page.getByRole("button", { name: "Add more details" }).click();
  // Safari fires compositionend first, so only the legacy keyCode marks the key as IME input.
  const prevented = await page.getByLabel("Merchant name").evaluate((input) => [229, 13].map((keyCode) => {
    const event = new KeyboardEvent("keydown", { key: "Enter", keyCode, bubbles: true, cancelable: true });
    input.dispatchEvent(event);
    return event.defaultPrevented;
  }));
  expect(prevented).toEqual([true, false]);
});
