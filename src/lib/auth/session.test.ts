import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/auth/session/route";
import { database, db } from "@/db/client";
import { users } from "@/db/schema";
import { createApiTokenStore } from "@/lib/auth/api-token-store";
import { clearSession, getCurrentUser, issueBearerSession } from "@/lib/auth/session";

const request = vi.hoisted(() => ({
  headers: new Headers(),
  cookies: new Map<string, { value: string }>(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => request.headers,
  cookies: async () => request.cookies,
}));

const store = createApiTokenStore(db);
const owner = "budget-owner";
const now = "2026-11-10T00:00:00.000Z";

describe("request credentials", () => {
  beforeAll(() => {
    migrate(db, { migrationsFolder: "drizzle" });
    db.insert(users).values({
      id: owner,
      email: "owner@example.com",
      passwordHash: "test",
      displayName: "Budget owner",
      createdAt: now,
      updatedAt: now,
    }).run();
  });

  beforeEach(() => {
    request.headers.delete("authorization");
    request.cookies.clear();
    db.update(users).set({ disabledAt: null }).where(eq(users.id, owner)).run();
  });

  afterAll(() => database.sqlite.close());

  it("authenticates API bearers and never treats them as session cookies", async () => {
    const { token } = store.issue(owner, "Budget");
    request.cookies.set("zemoney_session", { value: token });
    expect(await getCurrentUser()).toBeNull();
    request.headers.set("authorization", `Bearer  ${token}`);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { user: { id: owner } } });
  });

  it("never falls back to a valid cookie for revoked, invalid or malformed bearers", async () => {
    const issued = store.issue(owner, "Budget");
    request.cookies.set("zemoney_session", { value: issueBearerSession(owner).token });
    store.revoke(issued.id);
    for (const value of [`Bearer ${issued.token}`, "Bearer zowl_pat_invalid", "Basic abc"]) {
      request.headers.set("authorization", value);
      expect((await GET()).status).toBe(401);
    }
  });

  it("returns 401 when the owner has been disabled", async () => {
    const { token } = store.issue(owner, "Budget");
    request.headers.set("authorization", `Bearer ${token}`);
    db.update(users).set({ disabledAt: now }).where(eq(users.id, owner)).run();
    expect((await GET()).status).toBe(401);
  });

  it("leaves the API token and any cookie alone on logout", async () => {
    const { token } = store.issue(owner, "Budget");
    request.cookies.set("zemoney_session", { value: issueBearerSession(owner).token });
    request.headers.set("authorization", `Bearer ${token}`);
    database.sqlite.pragma("query_only = ON");
    try {
      await clearSession();
      expect((await getCurrentUser())?.id).toBe(owner);
    } finally {
      database.sqlite.pragma("query_only = OFF");
    }
    request.headers.delete("authorization");
    expect((await getCurrentUser())?.id).toBe(owner);
    await clearSession();
    expect(request.cookies.size).toBe(0);
    expect(await getCurrentUser()).toBeNull();
  });

  it("signs out a regular bearer without clearing the browser session", async () => {
    const { token } = issueBearerSession(owner);
    request.cookies.set("zemoney_session", { value: issueBearerSession(owner).token });
    request.headers.set("authorization", `Bearer ${token}`);
    expect((await getCurrentUser())?.id).toBe(owner);
    await clearSession();
    expect(await getCurrentUser()).toBeNull();
    request.headers.delete("authorization");
    expect((await getCurrentUser())?.id).toBe(owner);
  });
});
