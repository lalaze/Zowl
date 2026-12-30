import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import BetterSqlite3, { type RunResult } from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";

import * as schema from "@/db/schema";
import { normalizeMerchantName } from "@/lib/merchant";

function prepareDatabasePath(source: string) {
  if (source !== ":memory:" && !source.startsWith("file:")) {
    mkdirSync(dirname(source), { recursive: true });
  }
}

export function createDatabase(
  source = process.env.DATABASE_URL ?? ".data/zowl.sqlite",
) {
  prepareDatabasePath(source);

  const sqlite = new BetterSqlite3(source);
  sqlite.function("normalize_merchant", { deterministic: true }, normalizeMerchantName);
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");

  if (source !== ":memory:") {
    sqlite.pragma("journal_mode = WAL");
  }

  return {
    db: drizzle(sqlite, { schema }),
    sqlite,
  };
}

const globalForDatabase = globalThis as unknown as {
  zowlDatabase?: ReturnType<typeof createDatabase>;
};

export const database =
  globalForDatabase.zowlDatabase ?? createDatabase();

if (process.env.NODE_ENV !== "production") {
  globalForDatabase.zowlDatabase = database;
}

export const db = database.db;
/** A connection or a transaction on it. */
export type Database = BaseSQLiteDatabase<"sync", RunResult, typeof schema>;
