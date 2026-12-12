import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { database, db } from "../src/db/client";
import { users } from "../src/db/schema";
import { createApiTokenStore } from "../src/lib/auth/api-token-store";

const email = "budget@example.com";

async function run(...args: string[]) {
  const argv = process.argv;
  const exitCode = process.exitCode;
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    vi.resetModules();
    process.argv = [process.execPath, "scripts/api-token.ts", ...args];
    process.exitCode = 0;
    await import("./api-token");
    return {
      code: process.exitCode,
      stdout: output.mock.calls.flat().join("\n"),
      stderr: errors.mock.calls.flat().join("\n"),
    };
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    vi.restoreAllMocks();
  }
}

describe("API token CLI", () => {
  beforeAll(() => {
    migrate(db, { migrationsFolder: "drizzle" });
    const now = new Date().toISOString();
    db.insert(users).values({
      id: "owner", email, passwordHash: "test", displayName: "Owner",
      createdAt: now, updatedAt: now,
    }).run();
  });

  afterAll(() => database.sqlite.close());

  it("prints the secret once, lists the token by email and revokes it by id", async () => {
    const created = await run("create", "--email", email.toUpperCase(), "--name", " Budget bot ");
    expect(created.code).toBe(0);
    expect(created.stderr).toBe("");
    expect(created.stdout).toMatch(/^zowl_pat_[A-Za-z0-9_-]{43}$/u);
    const store = createApiTokenStore(db);
    expect(store.findUser(created.stdout)?.email).toBe(email);

    const listed = await run("list", "--email", email);
    expect(listed.code).toBe(0);
    expect(listed.stderr).toBe("");
    const [token] = store.list("owner");
    expect(JSON.parse(listed.stdout)).toEqual([
      { id: token.id, name: "Budget bot", createdAt: token.createdAt, revokedAt: null },
    ]);
    expect(await run("revoke", "--id", token.id)).toEqual({
      code: 0, stdout: "Token revoked", stderr: "",
    });
    expect(store.findUser(created.stdout)).toBeNull();
    expect(JSON.parse((await run("list", "--email", email)).stdout)[0].revokedAt).toBeTruthy();
  });

  it.each([
    ["create", "--email", email],
    ["create", "--email", email, "--name", "  "],
    ["create", "--name", "Budget"],
    ["list"],
    ["revoke"],
    ["remove", "--email", email],
    ["revoke", "--id", "missing", "--email", email],
  ])("rejects invalid arguments for %s", async (...args) => {
    const result = await run(...args);
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(result.stderr).toContain("create --email <email> --name <name>");
    expect(result.stderr).toContain("list --email <email>");
    expect(result.stderr).toContain("revoke --id <id>");
  });

  it("reports unknown accounts and tokens without printing a secret", async () => {
    expect(await run("list", "--email", "missing@example.com")).toEqual({
      code: 1, stdout: "", stderr: "Account not found",
    });
    expect(await run("revoke", "--id", "missing")).toEqual({
      code: 1, stdout: "", stderr: "Token not found or already revoked",
    });
  });
});
