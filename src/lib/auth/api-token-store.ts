import { randomBytes, randomUUID } from "node:crypto";

import { and, desc, eq, isNull } from "drizzle-orm";

import type { Database } from "@/db/client";
import { apiTokens, users } from "@/db/schema";
import { API_TOKEN_PREFIX } from "@/lib/auth/bearer";
import {
  hashSessionToken,
  sessionUserColumns,
  type SessionUser,
} from "@/lib/auth/session-store";

export function createApiTokenStore(database: Database) {
  function issue(userId: string, name: string) {
    const id = randomUUID();
    const token = API_TOKEN_PREFIX + randomBytes(32).toString("base64url");
    database
      .insert(apiTokens)
      .values({
        id,
        userId,
        name,
        tokenHash: hashSessionToken(token),
        createdAt: new Date().toISOString(),
      })
      .run();
    return { id, token };
  }

  function findUser(token: string): SessionUser | null {
    return (
      database
        .select(sessionUserColumns)
        .from(apiTokens)
        .innerJoin(users, eq(apiTokens.userId, users.id))
        .where(
          and(
            eq(apiTokens.tokenHash, hashSessionToken(token)),
            isNull(apiTokens.revokedAt),
            isNull(users.disabledAt),
          ),
        )
        .get() ?? null
    );
  }

  function list(userId: string) {
    return database
      .select({
        id: apiTokens.id,
        name: apiTokens.name,
        createdAt: apiTokens.createdAt,
        revokedAt: apiTokens.revokedAt,
      })
      .from(apiTokens)
      .where(eq(apiTokens.userId, userId))
      .orderBy(desc(apiTokens.createdAt))
      .all();
  }

  function revoke(id: string) {
    return database
      .update(apiTokens)
      .set({ revokedAt: new Date().toISOString() })
      .where(and(eq(apiTokens.id, id), isNull(apiTokens.revokedAt)))
      .run().changes > 0;
  }

  return { issue, findUser, list, revoke };
}
