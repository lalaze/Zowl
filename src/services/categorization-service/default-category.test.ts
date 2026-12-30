import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { categories, merchantCategoryRules } from "@/db/schema";
import { defaultCategories } from "@/lib/default-categories";
import { createTestDatabase, insertCategory, insertUser, type TestDatabase } from "@/test/database";
import { getDefaultCategory } from "./default-category";

it("translates legacy built-ins, preserves references and custom names, and resolves collisions", () => {
  const { db, sqlite } = createTestDatabase();
  const now = "2026-09-23T00:00:00.000Z";
  try {
    insertUser(db, { id: "owner" });
    // Source-language labels are migration input, as in an existing installation.
    const legacyNames = ["餐饮", "外卖", "交通", "购物", "娱乐", "居住", "医疗", "教育", "数码", "转账", "红包", "工资", "退款", "其他"];
    defaultCategories.forEach((category, index) =>
      insertCategory(db, { id: `owner:category:${category.key}`, userId: "owner", name: legacyNames[index], kind: category.kind, isSystem: true }));
    ["Food", "Food (built-in 1)", "自定义分类"].forEach((name, index) =>
      insertCategory(db, { id: `custom-${index}`, userId: "owner", name, kind: "expense" }));
    db.insert(merchantCategoryRules).values({
      id: "rule", userId: "owner", categoryId: "owner:category:food",
      normalizedMerchantName: "cafe", matchType: "exact", createdAt: now, updatedAt: now,
    }).run();

    const migration = readFileSync(path.resolve("drizzle/0017_english_default_categories.sql"), "utf8");
    sqlite.exec(migration);
    const after = db.select().from(categories).all();
    for (const category of defaultCategories) {
      const expectedName = category.key === "food" ? "Food (built-in 2)" : category.names.en;
      expect(getDefaultCategory(db, "owner", category.key)).toMatchObject({
        id: `owner:category:${category.key}`, name: expectedName,
      });
    }
    expect(after.filter((category) => !category.isSystem).map((category) => category.name))
      .toEqual(["Food", "Food (built-in 1)", "自定义分类"]);
    expect(db.select().from(merchantCategoryRules).get()?.categoryId).toBe("owner:category:food");
    expect(sqlite.pragma("foreign_key_check")).toEqual([]);
    sqlite.exec(migration);
    expect(db.select().from(categories).all()).toEqual(after);
  } finally {
    sqlite.close();
  }
});

describe("getDefaultCategory", () => {
  function withDatabase(run: (db: TestDatabase["db"]) => void) {
    const { db, sqlite } = createTestDatabase();
    try {
      insertUser(db, { id: "owner" });
      run(db);
    } finally {
      sqlite.close();
    }
  }

  it("finds built-ins by key whatever language they are named in", () => {
    withDatabase((db) => {
      insertCategory(db, { id: "owner:category:other", userId: "owner", name: "其他", kind: "both", isSystem: true });
      // A custom category with the English name must not win over the built-in.
      insertCategory(db, { id: "custom-other", userId: "owner", name: "Other", kind: "both" });

      expect(getDefaultCategory(db, "owner", "other")).toMatchObject({ id: "owner:category:other", name: "其他" });
    });
  });

  it("falls back to a default name in either language for accounts seeded with other ids", () => {
    withDatabase((db) => {
      insertCategory(db, { id: "category-food", userId: "owner", name: "餐饮", kind: "expense", isSystem: true });
      insertCategory(db, { id: "category-refund", userId: "owner", name: "Refund", kind: "income", isSystem: true });

      expect(getDefaultCategory(db, "owner", "food")?.id).toBe("category-food");
      expect(getDefaultCategory(db, "owner", "refund")?.id).toBe("category-refund");
      expect(getDefaultCategory(db, "owner", "other")).toBeUndefined();
    });
  });
});
