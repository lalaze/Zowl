import { createHash } from "node:crypto";

import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDatabase } from "@/db/client";
import { apiTokens, users } from "@/db/schema";
import { createApiTokenStore } from "@/lib/auth/api-token-store";

const owner = {
  id: "owner",
  email: "owner@example.com",
  displayName: "Ledger owner",
  role: "admin",
  avatarPreset: "cat",
  timezone: "UTC",
} as const;
const now = "2026-11-10T00:00:00.000Z";

describe("read-only API tokens", () => {
  let database: ReturnType<typeof createDatabase>;
  let store: ReturnType<typeof createApiTokenStore>;

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse(now) });
    database = createDatabase(":memory:");
    migrate(database.db, { migrationsFolder: "drizzle" });
    store = createApiTokenStore(database.db);
    const user = { ...owner, passwordHash: "test", createdAt: now, updatedAt: now };
    database.db
      .insert(users)
      .values([
        user,
        { ...user, id: "other", email: "other@example.com", role: "member" },
      ])
      .run();
  });

  afterEach(() => {
    vi.useRealTimers();
    database.sqlite.close();
  });

  it("keeps the owner index and delete policy in sync with the migration", () => {
    const { indexes, foreignKeys } = getTableConfig(apiTokens);
    const ownerIndexes = database.sqlite.prepare(
      `SELECT name FROM pragma_index_list('api_tokens') WHERE "unique" = 0`,
    ).all();
    expect(ownerIndexes).toEqual(indexes.map(({ config }) => ({ name: config.name })));
    expect(database.sqlite.pragma("foreign_key_list(api_tokens)")).toMatchObject([
      {
        table: "users",
        from: "user_id",
        to: "id",
        on_delete: foreignKeys[0].onDelete?.toUpperCase(),
      },
    ]);
  });

  it("stores only a SHA-256 hash and lists only the owner's token metadata", () => {
    const issued = store.issue(owner.id, "Budget");
    expect(issued.token).toMatch(/^zowl_pat_[A-Za-z0-9_-]{43}$/u);
    expect(database.db.select().from(apiTokens).get()).toEqual({
      id: issued.id,
      userId: owner.id,
      name: "Budget",
      tokenHash: createHash("sha256").update(issued.token).digest("hex"),
      createdAt: now,
      revokedAt: null,
    });
    store.issue("other", "Budget");
    expect(store.list(owner.id)).toEqual([
      { id: issued.id, name: "Budget", createdAt: now, revokedAt: null },
    ]);
  });

  it("reads the current owner without expiring and rejects unknown tokens", () => {
    store.issue("other", "Budget");
    const issued = store.issue(owner.id, "Budget");
    vi.setSystemTime("2036-01-01");
    expect(store.findUser(issued.token)).toEqual(owner);
    expect(store.findUser(issued.token + "x")).toBeNull();
    database.db
      .update(users)
      .set({ disabledAt: now })
      .where(eq(users.id, owner.id))
      .run();
    expect(store.findUser(issued.token)).toBeNull();
    database.db.delete(users).where(eq(users.id, owner.id)).run();
    expect(store.list(owner.id)).toEqual([]);
  });

  it("revokes only one token and preserves the original revocation time", () => {
    const first = store.issue(owner.id, "Budget");
    const second = store.issue(owner.id, "Budget");
    expect(first.token).not.toBe(second.token);
    expect(store.revoke(first.id)).toBe(true);
    expect(store.findUser(first.token)).toBeNull();
    expect(store.findUser(second.token)).toEqual(owner);
    vi.setSystemTime("2026-11-11");
    expect(store.revoke(first.id)).toBe(false);
    expect(store.list(owner.id)).toContainEqual({
      id: first.id,
      name: "Budget",
      createdAt: now,
      revokedAt: now,
    });
  });
});
