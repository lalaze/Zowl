import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";

function apiToken(...args: string[]) {
  return execFileSync(process.execPath, ["--import", "tsx", "scripts/api-token.ts", ...args], {
    env: { ...process.env, DATABASE_URL: ".data/zowl-e2e.sqlite" },
    encoding: "utf8",
  }).trim();
}

test("a read-only token can read its owner's ledger until revoked or disabled", async ({
  request,
}) => {
  test.setTimeout(120_000);
  const adminLogin = await request.post("/api/auth/token", {
    data: { email: "e2e@zowl.local", password: "zowl-e2e-password" },
  });
  expect(adminLogin.status()).toBe(200);
  const admin = { authorization: `Bearer ${(await adminLogin.json()).data.accessToken}` };
  const email = `budget-${randomUUID()}@example.com`;
  const account = { email, password: "test-budget-password" };
  const member = await request.post("/api/admin/accounts", { headers: admin, data: account });
  expect(member.status()).toBe(201);
  const ownerId = (await member.json()).data.id;

  const login = await request.post("/api/auth/token", { data: account });
  expect(login.status()).toBe(200);
  const session = { authorization: `Bearer ${(await login.json()).data.accessToken}` };
  const posted = await request.post("/api/transactions", {
    headers: session,
    data: {
      type: "expense",
      amount: "3.50",
      currency: "CNY",
      merchantName: "Sample Bakery",
      description: "Breakfast",
      categoryId: null,
      transactionTime: "2026-11-05T04:30:00.000Z",
      paymentMethod: "Test",
      confirmation: { id: randomUUID(), version: 1 },
    },
  });
  expect(posted.status()).toBe(201);
  const transactionId = (await posted.json()).data.id;

  const token = apiToken("create", "--email", email, "--name", "Budget");
  const headers = { authorization: `Bearer ${token}` };
  const ledger = await request.get("/api/transactions", { headers });
  expect(ledger.status()).toBe(200);
  expect((await ledger.json()).data.items).toMatchObject([{ id: transactionId }]);
  const owner = await request.get("/api/auth/session", { headers });
  expect((await owner.json()).data.user).toMatchObject({ id: ownerId, email });
  expect((await request.head("/api/auth/session", { headers })).status()).toBe(200);
  for (const url of [
    "/api/statistics/overview?month=2026-11",
    "/api/categories",
    "/api/captures/notifications",
  ]) {
    expect((await request.get(url, { headers })).status(), url).toBe(200);
  }
  expect((await request.get("/api/admin/accounts", { headers })).status()).toBe(403);

  for (const [method, url] of [
    ["POST", "/api/transactions"],
    ["PATCH", `/api/transactions/${transactionId}`],
    ["DELETE", `/api/transactions/${transactionId}`],
    ["POST", "/api/auth/logout"],
    ["POST", "/"],
    ["POST", "/settings"],
  ]) {
    const response = await request.fetch(url, {
      method,
      headers: url.startsWith("/api/") ? headers : { ...headers, "next-action": "example" },
    });
    expect(response.status(), url).toBe(403);
    expect((await response.json()).error.code).toBe("READ_ONLY_TOKEN");
  }
  expect((await request.get("/api/auth/session", { headers })).status()).toBe(200);

  const [listed] = JSON.parse(apiToken("list", "--email", email));
  apiToken("revoke", "--id", listed.id);
  expect((await request.get("/api/auth/session", { headers })).status()).toBe(401);

  const second = apiToken("create", "--email", email, "--name", "Replacement");
  const replacement = { authorization: `Bearer ${second}` };
  expect((await request.get("/api/auth/session", { headers: replacement })).status()).toBe(200);
  const disabled = await request.patch(`/api/admin/accounts/${ownerId}/status`, {
    headers: admin,
    data: { disabled: true },
  });
  expect(disabled.status()).toBe(200);
  expect((await request.get("/api/auth/session", { headers: replacement })).status()).toBe(401);
});
