import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, it } from "vitest";

import { createDatabase } from "@/db/client";
import { users } from "@/db/schema";

const migrations = path.resolve("drizzle");

/** Applies every migration up to and including `lastTag`, as an installation of that age holds them. */
function migrateThrough(database: ReturnType<typeof createDatabase>, lastTag: string) {
  const folder = mkdtempSync(path.join(os.tmpdir(), "zowl-migration-test-"));
  try {
    const journal = JSON.parse(readFileSync(path.join(migrations, "meta/_journal.json"), "utf8"));
    const last = journal.entries.findIndex((entry: { tag: string }) => entry.tag === lastTag);
    expect(last).toBeGreaterThan(-1);
    const entries = journal.entries.slice(0, last + 1);
    mkdirSync(path.join(folder, "meta"));
    writeFileSync(path.join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
    for (const entry of entries) {
      copyFileSync(path.join(migrations, `${entry.tag}.sql`), path.join(folder, `${entry.tag}.sql`));
    }
    migrate(database.db, { migrationsFolder: folder });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

it("upgrades the existing production migration history without changing account settings or screenshot columns", () => {
  const database = createDatabase(":memory:");
  try {
    migrateThrough(database, "0018_screenshot_submissions");
    const now = "2026-11-05T00:00:00.000Z";
    database.db.insert(users).values({
      id: "upgrade-user", email: "upgrade@example.com", passwordHash: "test",
      displayName: "Upgrade", createdAt: now, updatedAt: now,
    }).run();
    database.sqlite.prepare(`INSERT INTO notification_capture_settings
      (user_id, auto_post_alipay, auto_post_wechat, auto_post_cmb, auto_post_max_amount_minor, created_at, updated_at)
      VALUES (?, 1, 0, 1, 12345, ?, ?)`).run("upgrade-user", now, now);
    migrate(database.db, { migrationsFolder: migrations });
    migrate(database.db, { migrationsFolder: migrations });
    expect(database.sqlite.prepare("SELECT * FROM notification_capture_settings").get()).toEqual({
      user_id: "upgrade-user", auto_post_max_amount_minor: 12345, auto_post_payment_pages: 0,
      auto_post_trusted_max_amount_minor: 500000, created_at: now, updated_at: now,
    });
    const columns = database.sqlite.pragma("table_info(recognition_jobs)") as Array<{ name: string }>;
    expect(columns.map(column => column.name)).toEqual(expect.arrayContaining(["submission_id", "submission_digest"]));
    const captureColumns = database.sqlite.pragma("table_info(notification_captures)") as Array<{ name: string }>;
    expect(captureColumns.map(column => column.name)).toContain("order_details");
    expect(database.sqlite.pragma("foreign_key_check")).toEqual([]);
    expect(database.sqlite.pragma("integrity_check", { simple: true })).toBe("ok");
  } finally {
    database.sqlite.close();
  }
});

it("drops only the per-platform notification switches", () => {
  const database = createDatabase(":memory:");
  try {
    migrateThrough(database, "0023_recurring-expenses");
    const now = "2026-12-29T00:00:00.000Z";
    database.db.insert(users).values({
      id: "upgrade-user", email: "upgrade@example.com", passwordHash: "test",
      displayName: "Upgrade", createdAt: now, updatedAt: now,
    }).run();
    database.sqlite.prepare(`INSERT INTO notification_capture_settings
      (user_id, auto_post_alipay, auto_post_wechat, auto_post_cmb, auto_post_payment_pages,
       auto_post_max_amount_minor, auto_post_trusted_max_amount_minor, created_at, updated_at)
      VALUES (?, 1, 0, 1, 1, 12345, 67890, ?, ?)`).run("upgrade-user", now, now);
    const insertCapture = database.sqlite.prepare(`INSERT INTO notification_captures
      (id, user_id, idempotency_key, platform, source_package, notification_posted_at, parser_id, parser_version,
       evidence_digest, confidence_basis_points, normalized_data, validation_errors, warnings, created_at, updated_at)
      VALUES (?, 'upgrade-user', ?, 'alipay', 'com.eg.android.AlipayGphone', ?, ?, 1, 'digest', 9000, '{}', '[]', '[]', ?, ?)`);
    for (const parser of ["alipay_success_v1", "alipay_payment_page_v1"]) {
      insertCapture.run(parser, parser, now, parser, now, now);
    }
    const everythingElse = () => {
      const tables = database.sqlite
        .prepare("SELECT name, sql FROM sqlite_master WHERE name <> 'notification_capture_settings' AND name NOT LIKE '\\_\\_drizzle%' ESCAPE '\\' ORDER BY name")
        .all();
      return {
        tables,
        users: database.sqlite.prepare("SELECT * FROM users").all(),
        captures: database.sqlite.prepare("SELECT * FROM notification_captures ORDER BY id").all(),
      };
    };
    const before = everythingElse();
    expect(before.captures).toHaveLength(2);

    migrateThrough(database, "0024_drop_notification_auto_post");

    expect(database.sqlite.prepare("SELECT * FROM notification_capture_settings").all()).toEqual([{
      user_id: "upgrade-user", auto_post_payment_pages: 1, auto_post_max_amount_minor: 12345,
      auto_post_trusted_max_amount_minor: 67890, created_at: now, updated_at: now,
    }]);
    expect(everythingElse()).toEqual(before);
    expect(() => database.sqlite.exec("UPDATE notification_capture_settings SET auto_post_max_amount_minor = -1")).toThrow(/CHECK/);
    expect(database.sqlite.pragma("foreign_key_check")).toEqual([]);
    expect(database.sqlite.pragma("integrity_check", { simple: true })).toBe("ok");
  } finally {
    database.sqlite.close();
  }
});
