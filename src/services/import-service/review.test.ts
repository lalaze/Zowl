import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createDatabase } from "@/db/client";
import {
  categories,
  importBatches,
  importItems,
  storedFiles,
  transactions,
  users,
} from "@/db/schema";
import { createTransactionFingerprint } from "@/lib/fingerprint";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import type { ImportItemEditInput } from "@/services/import-service/cleaner";
import { createLocalFileStorage } from "@/services/file-storage-service";
import { createImportService, ImportServiceError } from "@/services/import-service";

const userId = "review-user";
const otherUserId = "other-review-user";

function alipayCsv(rows: string[]) {
  return [
    "Alipay transaction details",
    "Alipay transaction ID,Transaction creation time,Counterparty,Item name,Amount (CNY),Income/Expense,Transaction status,Payment method",
    ...rows,
  ].join("\n");
}

function validRow(id: string, time: string, merchant: string, amount: string) {
  return `${id},${time},${merchant},Item,${amount},Expense,Transaction successful,Alipay balance`;
}

function invalidRow(id: string, time: string) {
  return `${id},${time},Broken shop,Item,9.00,Unknown,Transaction successful,Alipay balance`;
}
function shownWarnings(warnings: { code: string; message: string }[]) {
  return warnings.map((warning) => [
    warning.code,
    localizeServerMessage(warning.message, "zh"),
  ]);
}

function localized(error: unknown) {
  expect(error).toBeInstanceOf(ImportServiceError);
  const { code, status, message } = error as ImportServiceError;
  return { code, status, message: localizeServerMessage(message, "zh") };
}

function refusal(action: () => unknown) {
  try {
    action();
  } catch (error) {
    return localized(error);
  }
  throw new Error("expected the action to be refused");
}



describe("import review", () => {
  let database: ReturnType<typeof createDatabase>;
  let storageRoot: string;
  let service: ReturnType<typeof createImportService>;

  beforeEach(async () => {
    database = createDatabase(":memory:");
    migrate(database.db, {
      migrationsFolder: path.resolve(process.cwd(), "drizzle"),
    });
    const now = "2026-07-15T00:00:00.000Z";
    database.db
      .insert(users)
      .values(
        [userId, otherUserId].map((id) => ({
          id,
          email: `${id}@example.com`,
          passwordHash: "test",
          displayName: id,
          timezone: "Asia/Shanghai",
          createdAt: now,
          updatedAt: now,
        })),
      )
      .run();
    database.db
      .insert(categories)
      .values([
        { id: "food", userId, name: "Food", kind: "expense", isSystem: true, sortOrder: 0, createdAt: now, updatedAt: now },
        { id: "salary", userId, name: "Salary", kind: "income", isSystem: true, sortOrder: 1, createdAt: now, updatedAt: now },
        { id: "other", userId, name: "Other", kind: "both", isSystem: true, sortOrder: 2, createdAt: now, updatedAt: now },
        { id: "foreign-food", userId: otherUserId, name: "Food", kind: "expense", isSystem: true, sortOrder: 0, createdAt: now, updatedAt: now },
      ])
      .run();
    storageRoot = await mkdtemp(path.join(tmpdir(), "zowl-review-"));
    process.env.FILE_STORAGE_ROOT = storageRoot;
    service = createImportService(
      database.db,
      createLocalFileStorage(database.db),
    );
  });

  afterEach(async () => {
    database.sqlite.close();
    await rm(storageRoot, { recursive: true, force: true });
    delete process.env.FILE_STORAGE_ROOT;
  });

  async function stage(rows: string[], owner = userId) {
    const staged = await service.upload(
      owner,
      new File([alipayCsv(rows)], "statement.csv", { type: "text/csv" }),
    );
    const items = service.getReview(owner, staged.batchId).items;
    return { batchId: staged.batchId, items };
  }

  function insertTransaction(
    id: string,
    facts: {
      source: "alipay" | "manual";
      amountMinor: number;
      merchantName: string;
      transactionTime: string;
      platformTransactionId?: string;
    },
  ) {
    const fingerprintInput = {
      source: facts.source,
      type: "expense" as const,
      amountMinor: facts.amountMinor,
      currency: "CNY",
      merchantName: facts.merchantName,
      transactionTime: facts.transactionTime,
    };
    database.db
      .insert(transactions)
      .values({
        id,
        userId,
        ...fingerprintInput,
        platformTransactionId: facts.platformTransactionId ?? null,
        categoryId: "food",
        createdAt: facts.transactionTime,
        updatedAt: facts.transactionTime,
        fingerprint: createTransactionFingerprint(fingerprintInput),
        duplicateStatus: "unique",
        needsReview: false,
      })
      .run();
  }

  function batchRow(batchId: string) {
    return database.db
      .select()
      .from(importBatches)
      .where(eq(importBatches.id, batchId))
      .get()!;
  }

  function edit(overrides: Partial<ImportItemEditInput> = {}): ImportItemEditInput {
    return {
      type: "expense",
      amount: "12.00",
      currency: "CNY",
      merchantName: "Cedar Coffee",
      description: "Latte",
      categoryId: null,
      transactionTime: "2026-07-15T04:00:00.000Z",
      paymentMethod: "Alipay balance",
      platformTransactionId: "ALI-EDITED",
      status: "Transaction successful",
      decision: "import",
      ...overrides,
    };
  }

  describe("updateItem", () => {
    it("turns an invalid row into a valid candidate and refreshes the batch counts", async () => {
      const { batchId, items } = await stage([
        invalidRow("ALI-FIX", "2026-07-15 12:00:00"),
      ]);
      expect(batchRow(batchId)).toMatchObject({ validCount: 0, failedCount: 1 });

      const updated = service.updateItem(userId, batchId, items[0]!.id, edit({
        amount: "12.5",
        paymentMethod: "Credit card",
        platformTransactionId: "ALI-FIX",
        status: "Paid",
      }));

      expect(updated).toMatchObject({
        id: items[0]!.id,
        validationErrors: [],
        warnings: [],
        decision: "import",
        duplicateStatus: "unique",
        duplicateTransactionId: null,
        duplicateAssessmentDigest: null,
        enrichmentData: null,
        resultCode: null,
        resultTransactionId: null,
      });
      expect(updated.normalizedData).toEqual({
        type: "expense",
        amount: "12.50",
        amountMinor: 1_250,
        currency: "CNY",
        merchantName: "Cedar Coffee",
        description: "Latte",
        categoryId: "food",
        categoryName: "Food",
        transactionTime: "2026-07-15T04:00:00.000Z",
        source: "alipay",
        paymentMethod: "Credit card",
        platformTransactionId: "ALI-FIX",
        status: "Paid",
      });
      expect(service.getReview(userId, batchId).items[0]).toEqual(updated);
      expect(batchRow(batchId)).toMatchObject({ validCount: 1, failedCount: 0 });
    });

    it("keeps a chosen category and records its name", async () => {
      const { batchId, items } = await stage([
        validRow("ALI-CAT", "2026-07-15 12:00:00", "Cedar Coffee", "12.00"),
      ]);

      const updated = service.updateItem(
        userId,
        batchId,
        items[0]!.id,
        edit({ categoryId: "other" }),
      );

      expect(updated.normalizedData).toMatchObject({
        categoryId: "other",
        categoryName: "Other",
      });
    });

    it("accepts one minor unit and rejects zero or malformed amounts", async () => {
      const { batchId, items } = await stage([
        validRow("ALI-AMT", "2026-07-15 12:00:00", "Cedar Coffee", "12.00"),
      ]);
      const itemId = items[0]!.id;

      for (const amount of ["0", "0.00", "twelve"]) {
        expect(
          refusal(() => service.updateItem(userId, batchId, itemId, edit({ amount }))),
        ).toEqual({
          code: "INVALID_AMOUNT",
          status: 422,
          message: "金额格式不正确",
        });
      }
      expect(
        service.updateItem(userId, batchId, itemId, edit({ amount: "0.01" }))
          .normalizedData,
      ).toMatchObject({ amount: "0.01", amountMinor: 1 });
    });

    it("rejects unknown batches, items, categories and corrupted staged data", async () => {
      const { batchId, items } = await stage([
        validRow("ALI-ERR", "2026-07-15 12:00:00", "Cedar Coffee", "12.00"),
      ]);
      const other = await stage([
        validRow("ALI-ERR-2", "2026-07-15 13:00:00", "Cedar Coffee", "13.00"),
      ]);
      const itemId = items[0]!.id;

      expect(
        refusal(() => service.updateItem(userId, "missing-batch", itemId, edit())),
      ).toEqual({
        code: "BATCH_NOT_FOUND",
        status: 404,
        message: "导入批次不存在",
      });
      expect(
        refusal(() => service.updateItem(otherUserId, batchId, itemId, edit())),
      ).toEqual({
        code: "BATCH_NOT_FOUND",
        status: 404,
        message: "导入批次不存在",
      });
      expect(
        refusal(() => service.updateItem(userId, other.batchId, itemId, edit())),
      ).toEqual({
        code: "ITEM_NOT_FOUND",
        status: 404,
        message: "导入记录不存在",
      });
      expect(
        refusal(() => service.updateItem(userId, batchId, itemId, edit({ categoryId: "missing" }))),
      ).toEqual({
        code: "CATEGORY_NOT_FOUND",
        status: 422,
        message: "所选分类不存在",
      });
      expect(
        refusal(() =>
          service.updateItem(userId, batchId, itemId, edit({ categoryId: "foreign-food" })),
        ),
      ).toEqual({
        code: "CATEGORY_NOT_FOUND",
        status: 422,
        message: "所选分类不存在",
      });
      expect(
        refusal(() => service.updateItem(userId, batchId, itemId, edit({ categoryId: "salary" }))),
      ).toEqual({
        code: "CATEGORY_KIND_MISMATCH",
        status: 422,
        message: "所选分类不适用于该交易类型",
      });
      expect(
        service.updateItem(userId, batchId, itemId, edit({ type: "income", categoryId: "salary" }))
          .normalizedData,
      ).toMatchObject({ type: "income", categoryId: "salary", categoryName: "Salary" });

      database.db
        .update(importItems)
        .set({ normalizedData: { amount: "12.00" } })
        .where(eq(importItems.id, itemId))
        .run();
      expect(
        refusal(() => service.updateItem(userId, batchId, itemId, edit())),
      ).toEqual({
        code: "INVALID_STAGED_DATA",
        status: 409,
        message: "暂存数据已损坏",
      });
    });

    it("treats a staged row whose currency is not a three-letter code as corrupted", async () => {
      const { batchId, items } = await stage([
        validRow("ALI-STORED-CUR", "2026-07-15 12:00:00", "Cedar Coffee", "12.00"),
      ]);
      const itemId = items[0]!.id;
      const storeCurrency = (currency: string) =>
        database.db
          .update(importItems)
          .set({
            normalizedData: {
              ...(items[0]!.normalizedData as Record<string, unknown>),
              currency,
            },
          })
          .where(eq(importItems.id, itemId))
          .run();

      for (const currency of ["1CNY", "CNYD", "cny", "CN"]) {
        storeCurrency(currency);
        expect(refusal(() => service.updateItem(userId, batchId, itemId, edit()))).toEqual({
          code: "INVALID_STAGED_DATA",
          status: 409,
          message: "暂存数据已损坏",
        });
      }

      storeCurrency("USD");
      expect(
        service.updateItem(userId, batchId, itemId, edit()).normalizedData,
      ).toMatchObject({ currency: "CNY", amountMinor: 1_200 });
    });

    it("refuses edits after the batch is confirmed", async () => {
      const { batchId, items } = await stage([
        validRow("ALI-DONE", "2026-07-15 12:00:00", "Cedar Coffee", "12.00"),
      ]);
      service.confirm(userId, batchId);

      expect(
        refusal(() => service.updateItem(userId, batchId, items[0]!.id, edit())),
      ).toEqual({
        code: "BATCH_NOT_EDITABLE",
        status: 409,
        message: "导入批次已不可编辑",
      });
    });

    it("reassesses duplicates against the edited facts", async () => {
      insertTransaction("existing-exact", {
        source: "alipay",
        amountMinor: 1_200,
        merchantName: "Harbor Bakery",
        transactionTime: "2026-07-15T04:00:00.000Z",
        platformTransactionId: "ALI-TAKEN",
      });
      insertTransaction("existing-near", {
        source: "manual",
        amountMinor: 2_500,
        merchantName: "Maple Bookshop",
        transactionTime: "2026-07-15T06:00:00.000Z",
      });
      const { batchId, items } = await stage([
        validRow("ALI-EDIT-1", "2026-07-15 20:00:00", "Cedar Coffee", "12.00"),
      ]);
      const itemId = items[0]!.id;

      const exact = service.updateItem(userId, batchId, itemId, edit({
        merchantName: "Harbor Bakery",
        platformTransactionId: "ALI-TAKEN",
        decision: "import_anyway",
      }));
      expect(exact).toMatchObject({
        duplicateStatus: "duplicate",
        duplicateTransactionId: "existing-exact",
        duplicateAssessmentDigest: null,
        decision: "skip",
      });
      expect(shownWarnings(exact.warnings)).toEqual([
        ["DUPLICATE_MATCH", "平台交易号完全相同"],
      ]);

      const possibleEdit = edit({
        amount: "25.00",
        merchantName: "Maple Bookshop",
        transactionTime: "2026-07-15T06:04:00.000Z",
        platformTransactionId: "ALI-EDIT-1",
      });
      const possible = service.updateItem(userId, batchId, itemId, possibleEdit);
      expect(possible).toMatchObject({
        duplicateStatus: "possible_duplicate",
        duplicateTransactionId: "existing-near",
        duplicateAssessmentDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
        decision: "pending",
      });
      expect(shownWarnings(possible.warnings)).toEqual([
        ["DUPLICATE_MATCH", "金额和商户相同，交易时间相差不超过 5 分钟"],
      ]);
      expect(
        service.updateItem(userId, batchId, itemId, {
          ...possibleEdit,
          decision: "import_anyway",
        }).decision,
      ).toBe("import_anyway");
      expect(
        service.updateItem(userId, batchId, itemId, {
          ...possibleEdit,
          decision: "skip",
        }).decision,
      ).toBe("skip");

      expect(
        service.updateItem(userId, batchId, itemId, edit({
          transactionTime: "2026-07-15T06:05:01.000Z",
          amount: "25.00",
          merchantName: "Maple Bookshop",
          decision: "import_anyway",
        })),
      ).toMatchObject({
        duplicateStatus: "unique",
        duplicateTransactionId: null,
        decision: "import",
        warnings: [],
      });
      expect(batchRow(batchId)).toMatchObject({ duplicateCount: 0, skippedCount: 0 });
    });
  });

  describe("setItemDecision", () => {
    it("resolves each decision against the row's duplicate status", async () => {
      insertTransaction("existing-exact", {
        source: "alipay",
        amountMinor: 4_200,
        merchantName: "Harbor Bakery",
        transactionTime: "2026-07-16T02:00:00.000Z",
        platformTransactionId: "ALI-DUP",
      });
      insertTransaction("existing-near", {
        source: "manual",
        amountMinor: 2_500,
        merchantName: "Maple Bookshop",
        transactionTime: "2026-07-16T03:00:00.000Z",
      });
      const { batchId, items } = await stage([
        validRow("ALI-UNIQUE", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
        validRow("ALI-DUP", "2026-07-16 10:00:00", "Harbor Bakery", "42.00"),
        validRow("ALI-NEAR", "2026-07-16 11:03:00", "Maple Bookshop", "25.00"),
      ]);
      const [unique, duplicate, possible] = items.map((item) => item.id);
      const decide = (
        itemId: string,
        decision: "skip" | "import" | "import_anyway",
      ) => service.setItemDecision(userId, batchId, itemId!, decision);

      expect(decide(unique!, "import_anyway")).toBe("import");
      expect(decide(unique!, "skip")).toBe("skip");
      expect(decide(unique!, "import")).toBe("import");
      expect(decide(duplicate!, "import")).toBe("skip");
      expect(decide(duplicate!, "import_anyway")).toBe("skip");
      expect(decide(possible!, "import")).toBe("pending");
      expect(decide(possible!, "import_anyway")).toBe("import_anyway");
      expect(service.getNextUnresolvedDuplicate(userId, batchId)).toBeNull();
      expect(decide(possible!, "skip")).toBe("skip");

      expect(
        service.getReview(userId, batchId).items.map((item) => item.decision),
      ).toEqual(["import", "skip", "skip"]);
      expect(batchRow(batchId)).toMatchObject({ skippedCount: 2 });
    });

    it("rejects posting an invalid row but lets the user skip it", async () => {
      const { batchId, items } = await stage([
        invalidRow("ALI-BAD", "2026-07-16 09:00:00"),
      ]);
      const itemId = items[0]!.id;

      for (const decision of ["import", "import_anyway"] as const) {
        expect(
          refusal(() => service.setItemDecision(userId, batchId, itemId, decision)),
        ).toEqual({
          code: "ITEM_HAS_ERRORS",
          status: 422,
          message: "请先修正有误的字段",
        });
      }
      expect(service.setItemDecision(userId, batchId, itemId, "skip")).toBe("skip");
      expect(service.getNextUnresolvedError(userId, batchId)).toBeNull();
    });

    it("rejects unknown items, other users and finished batches", async () => {
      const { batchId, items } = await stage([
        validRow("ALI-DEC", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
      ]);
      const itemId = items[0]!.id;

      expect(
        refusal(() => service.setItemDecision(userId, batchId, "missing-item", "skip")),
      ).toEqual({
        code: "ITEM_NOT_FOUND",
        status: 404,
        message: "导入记录不存在",
      });
      expect(
        refusal(() => service.setItemDecision(userId, "missing-batch", itemId, "skip")),
      ).toEqual({
        code: "ITEM_NOT_FOUND",
        status: 404,
        message: "导入记录不存在",
      });
      expect(
        refusal(() => service.setItemDecision(otherUserId, batchId, itemId, "skip")),
      ).toEqual({
        code: "ITEM_NOT_FOUND",
        status: 404,
        message: "导入记录不存在",
      });

      service.confirm(userId, batchId);
      expect(
        refusal(() => service.setItemDecision(userId, batchId, itemId, "skip")),
      ).toEqual({
        code: "BATCH_NOT_EDITABLE",
        status: 409,
        message: "导入批次已不可编辑",
      });
    });
  });

  describe("getReview", () => {
    it("pages rows in row order and clamps the page and page size", async () => {
      const { batchId } = await stage(
        Array.from({ length: 5 }, (_, index) =>
          validRow(`ALI-PAGE-${index}`, `2026-07-16 0${index}:00:00`, "Cedar Coffee", `1${index}.00`),
        ),
      );
      const page = (options: Parameters<typeof service.getReview>[2]) => {
        const review = service.getReview(userId, batchId, options);
        return {
          rows: review.items.map((item) => item.rowNumber),
          pagination: review.pagination,
        };
      };

      expect(page({ page: 2, pageSize: 2 })).toEqual({
        rows: [5, 6],
        pagination: { page: 2, pageSize: 2, totalPages: 3, totalCount: 5, filter: "all" },
      });
      expect(page({ page: 99, pageSize: 2 })).toMatchObject({
        rows: [7],
        pagination: { page: 3 },
      });
      expect(page({ page: 0, pageSize: 2 })).toMatchObject({
        rows: [3, 4],
        pagination: { page: 1 },
      });
      expect(page({ pageSize: 0 })).toMatchObject({
        rows: [3],
        pagination: { pageSize: 1, totalPages: 5 },
      });
      expect(page({ pageSize: 500 })).toMatchObject({
        rows: [3, 4, 5, 6, 7],
        pagination: { pageSize: 100, totalPages: 1 },
      });
      expect(page({})).toMatchObject({
        pagination: { page: 1, pageSize: 50, totalPages: 1, filter: "all" },
      });
    });

    it("filters pending and invalid rows and counts every decision and issue", async () => {
      insertTransaction("existing-near", {
        source: "manual",
        amountMinor: 2_500,
        merchantName: "Maple Bookshop",
        transactionTime: "2026-07-16T03:00:00.000Z",
      });
      const { batchId, items } = await stage([
        validRow("ALI-F-OK", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
        validRow("ALI-F-NEAR", "2026-07-16 11:03:00", "Maple Bookshop", "25.00"),
        invalidRow("ALI-F-BAD-1", "2026-07-16 12:00:00"),
        invalidRow("ALI-F-BAD-2", "2026-07-16 13:00:00"),
        "ALI-F-CLOSED,2026-07-16 14:00:00,Closed shop,Order,9.00,Expense,Transaction closed,Alipay balance",
        validRow("ALI-F-ANYWAY", "2026-07-16 15:00:00", "Pine Diner", "30.00"),
      ]);
      service.setItemDecision(userId, batchId, items[3]!.id, "skip");
      database.db
        .update(importItems)
        .set({ decision: "import_anyway" })
        .where(eq(importItems.id, items[5]!.id))
        .run();

      const all = service.getReview(userId, batchId);
      expect(all.decisionCounts).toEqual({
        pending: 2,
        import: 1,
        skip: 2,
        importAnyway: 1,
      });
      expect(all.issueCounts).toEqual({
        invalid: 2,
        unresolvedInvalid: 1,
        unresolvedDuplicate: 1,
        unresolvedEnrichment: 0,
      });
      expect(all.fileName).toBe("statement.csv");
      expect(all.fileSize).toBe(
        database.db.select().from(storedFiles).get()!.size,
      );

      const pending = service.getReview(userId, batchId, { filter: "pending" });
      expect(pending.items.map((item) => item.rowNumber)).toEqual([4]);
      expect(pending.pagination).toMatchObject({ totalCount: 1, filter: "pending" });

      const errors = service.getReview(userId, batchId, { filter: "errors" });
      expect(errors.items.map((item) => item.rowNumber)).toEqual([5, 6]);
      expect(errors.pagination).toMatchObject({ totalCount: 2, totalPages: 1 });

      service.setItemDecision(userId, batchId, items[1]!.id, "skip");
      const nothingPending = service.getReview(userId, batchId, { filter: "pending" });
      expect(nothingPending.items).toEqual([]);
      expect(nothingPending.pagination).toMatchObject({
        page: 1,
        totalPages: 1,
        totalCount: 0,
      });
    });

    it("hides another user's batch", async () => {
      const { batchId } = await stage([
        validRow("ALI-PRIVATE", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
      ]);

      expect(
        refusal(() => service.getReview(otherUserId, batchId)),
      ).toEqual({
        code: "BATCH_NOT_FOUND",
        status: 404,
        message: "导入批次不存在",
      });
    });
  });

  describe("listBatches", () => {
    it("lists the user's own batches newest first within the limit bounds", async () => {
      const now = "2026-07-15T00:00:00.000Z";
      const insertBatch = (owner: string, index: number) => {
        const fileId = `file-${owner}-${index}`;
        database.db
          .insert(storedFiles)
          .values({
            id: fileId,
            userId: owner,
            kind: "bill",
            originalName: `statement-${index}.csv`,
            storageKey: `${owner}/${index}.csv`,
            mimeType: "text/csv",
            extension: "csv",
            size: 10,
            sha256: "0".repeat(64),
            createdAt: now,
          })
          .run();
        database.db
          .insert(importBatches)
          .values({
            id: `batch-${owner}-${index}`,
            userId: owner,
            fileId,
            source: "alipay",
            status: "reviewing",
            totalCount: index,
            createdAt: new Date(Date.UTC(2026, 6, 1, 0, index)).toISOString(),
            updatedAt: now,
          })
          .run();
      };
      for (let index = 0; index < 52; index += 1) insertBatch(userId, index);
      insertBatch(otherUserId, 99);

      const ids = (limit?: number) =>
        service.listBatches(userId, limit).map((batch) => batch.id);

      expect(service.listBatches(userId, 1)).toEqual([
        {
          id: `batch-${userId}-51`,
          source: "alipay",
          status: "reviewing",
          fileName: "statement-51.csv",
          totalCount: 51,
          importedCount: 0,
          failedCount: 0,
          createdAt: "2026-07-01T00:51:00.000Z",
        },
      ]);
      expect(ids()).toEqual(
        Array.from({ length: 10 }, (_, index) => `batch-${userId}-${51 - index}`),
      );
      expect(ids(0)).toEqual([`batch-${userId}-51`]);
      expect(ids(500)).toHaveLength(50);
      expect(ids(500)).not.toContain(`batch-${otherUserId}-99`);
    });
  });

  describe("next unresolved rows", () => {
    it("walks invalid rows in row order and skips other batches", async () => {
      const { batchId, items } = await stage([
        validRow("ALI-N-OK", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
        invalidRow("ALI-N-BAD-1", "2026-07-16 12:00:00"),
        invalidRow("ALI-N-BAD-2", "2026-07-16 13:00:00"),
      ]);
      const other = await stage([invalidRow("ALI-N-BAD-3", "2026-07-16 14:00:00")]);

      expect(service.getNextUnresolvedError(userId, batchId)).toMatchObject({
        id: items[1]!.id,
        rowNumber: 4,
      });
      service.setItemDecision(userId, batchId, items[1]!.id, "skip");
      expect(service.getNextUnresolvedError(userId, batchId)).toMatchObject({
        id: items[2]!.id,
        rowNumber: 5,
      });
      service.setItemDecision(userId, batchId, items[2]!.id, "skip");
      expect(service.getNextUnresolvedError(userId, batchId)).toBeNull();
      expect(service.getNextUnresolvedError(userId, other.batchId)).toMatchObject({
        rowNumber: 3,
      });
      expect(service.getNextUnresolvedError(otherUserId, other.batchId)).toBeNull();
    });

    it("walks possible duplicates in row order and resolves the matched row by ID or legacy row number", async () => {
      insertTransaction("existing-near-1", {
        source: "manual",
        amountMinor: 2_500,
        merchantName: "Maple Bookshop",
        transactionTime: "2026-07-16T03:00:00.000Z",
      });
      insertTransaction("existing-near-2", {
        source: "manual",
        amountMinor: 3_500,
        merchantName: "Pine Diner",
        transactionTime: "2026-07-16T05:00:00.000Z",
      });
      const { batchId, items } = await stage([
        validRow("ALI-D-OK", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
        validRow("ALI-D-NEAR-1", "2026-07-16 11:03:00", "Maple Bookshop", "25.00"),
        validRow("ALI-D-NEAR-2", "2026-07-16 13:03:00", "Pine Diner", "35.00"),
      ]);

      expect(service.getNextUnresolvedDuplicate(userId, batchId)).toMatchObject({
        item: { id: items[1]!.id, duplicateTransactionId: "existing-near-1" },
        matchedItem: null,
      });

      database.db
        .update(importItems)
        .set({
          warnings: [
            {
              code: "DUPLICATE_MATCH",
              message: "May match batch row 3 as the same transaction",
              matchedItemId: items[0]!.id,
              matchedRowNumber: 5,
            },
          ],
        })
        .where(eq(importItems.id, items[1]!.id))
        .run();
      expect(
        service.getNextUnresolvedDuplicate(userId, batchId)?.matchedItem,
      ).toMatchObject({ id: items[0]!.id, rowNumber: 3 });

      database.db
        .update(importItems)
        .set({
          warnings: [
            { code: "NON_SETTLED_STATUS", message: "May match batch row 4" },
            {
              code: "DUPLICATE_MATCH",
              message: "Possible duplicate",
              matchedRowNumber: 5,
            },
          ],
        })
        .where(eq(importItems.id, items[1]!.id))
        .run();
      expect(
        service.getNextUnresolvedDuplicate(userId, batchId)?.matchedItem,
      ).toMatchObject({ id: items[2]!.id, rowNumber: 5 });

      service.setItemDecision(userId, batchId, items[1]!.id, "skip");
      expect(service.getNextUnresolvedDuplicate(userId, batchId)).toMatchObject({
        item: { id: items[2]!.id, rowNumber: 5 },
      });
      expect(service.getNextUnresolvedDuplicate(otherUserId, batchId)).toBeNull();
    });

    it("finds the matched row named by a legacy warning that has no matched IDs", async () => {
      insertTransaction("existing-legacy", {
        source: "manual",
        amountMinor: 2_500,
        merchantName: "Maple Bookshop",
        transactionTime: "2026-07-16T03:00:00.000Z",
      });
      const { batchId, items } = await stage([
        validRow("ALI-L-DUP", "2026-07-16 11:03:00", "Maple Bookshop", "25.00"),
        ...Array.from({ length: 9 }, (_, index) =>
          validRow(`ALI-L-${index}`, `2026-07-17 0${index}:00:00`, `Shop ${index}`, "10.00"),
        ),
      ]);
      const legacyWarning = (message: string) =>
        database.db
          .update(importItems)
          .set({ warnings: [{ code: "DUPLICATE_MATCH", message }] })
          .where(eq(importItems.id, items[0]!.id))
          .run();
      const matchedRow = () =>
        service.getNextUnresolvedDuplicate(userId, batchId)?.matchedItem?.rowNumber ?? null;

      legacyWarning("可能与本批次第 12 行是同一笔交易");
      expect(matchedRow()).toBe(12);
      legacyWarning("May match batch row 7 as the same transaction");
      expect(matchedRow()).toBe(7);
      legacyWarning("Possible duplicate");
      expect(matchedRow()).toBeNull();
      expect(service.getNextUnresolvedDuplicate(userId, batchId)?.item.id).toBe(items[0]!.id);
    });
  });
});
