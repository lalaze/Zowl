import path from "node:path";

import { migrate } from "drizzle-orm/better-sqlite3/migrator";

import { createDatabase, type Database } from "@/db/client";
import { categories, users } from "@/db/schema";

const seededAt = "2026-07-16T00:00:00.000Z";

export type TestDatabase = ReturnType<typeof createDatabase>;

/** An in-memory database with every migration applied. The caller closes it. */
export function createTestDatabase(): TestDatabase {
  const database = createDatabase(":memory:");
  migrate(database.db, { migrationsFolder: path.resolve("drizzle") });
  return database;
}

type UserRow = typeof users.$inferInsert;
type CategoryRow = typeof categories.$inferInsert;

export function insertUser(db: Database, user: Pick<UserRow, "id"> & Partial<UserRow>) {
  db.insert(users)
    .values({
      email: `${user.id}@example.com`,
      passwordHash: "test",
      displayName: user.id,
      createdAt: seededAt,
      updatedAt: seededAt,
      ...user,
    })
    .run();
}

/** Columns left out keep their schema default, so a category is custom unless `isSystem` is set. */
export function insertCategory(
  db: Database,
  category: Omit<CategoryRow, "createdAt" | "updatedAt">,
) {
  db.insert(categories)
    .values({ createdAt: seededAt, updatedAt: seededAt, ...category })
    .run();
}
