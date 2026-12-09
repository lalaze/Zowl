import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { and, eq } from "drizzle-orm";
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
import { createLocalFileStorage } from "@/services/file-storage-service";
import {
  createImportService,
  fieldMappingSchema,
  ImportServiceError,
} from "@/services/import-service";

const userId = "staging-user";
const alipayHeader = [
  "Alipay transaction details",
  "Alipay transaction ID,Transaction creation time,Counterparty,Item name,Amount (CNY),Income/Expense,Transaction status,Payment method",
];

function alipayCsv(rows: string[]) {
  return [...alipayHeader, ...rows].join("\n");
}

function csvFile(content: BlobPart, name = "statement.csv") {
  return new File([content], name, { type: "text/csv" });
}
function localized(error: unknown) {
  expect(error).toBeInstanceOf(ImportServiceError);
  const { code, status, message } = error as ImportServiceError;
  return { code, status, message: localizeServerMessage(message, "zh") };
}


async function rejection(action: Promise<unknown>) {
  return localized(
    await action.then(
      () => new Error("expected a rejection"),
      (error: unknown) => error,
    ),
  );
}


describe("import staging", () => {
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
      .values({
        id: userId,
        email: "staging@example.com",
        passwordHash: "test",
        displayName: "Staging",
        timezone: "Asia/Shanghai",
        createdAt: now,
        updatedAt: now,
      })
      .run();
    database.db
      .insert(categories)
      .values([
        { id: "food", userId, name: "Food", kind: "expense", isSystem: true, sortOrder: 0, createdAt: now, updatedAt: now },
        { id: "salary", userId, name: "Salary", kind: "income", isSystem: true, sortOrder: 1, createdAt: now, updatedAt: now },
        { id: "other", userId, name: "Other", kind: "both", isSystem: true, sortOrder: 2, createdAt: now, updatedAt: now },
      ])
      .run();
    storageRoot = await mkdtemp(path.join(tmpdir(), "zowl-staging-"));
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

  function insertTransaction(
    id: string,
    facts: {
      source: "alipay" | "wechat" | "other" | "manual";
      type: "expense" | "income";
      amountMinor: number;
      merchantName: string | null;
      transactionTime: string;
      platformTransactionId?: string | null;
    },
  ) {
    const fingerprintInput = {
      source: facts.source,
      type: facts.type,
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

  function batchRows() {
    return database.db.select().from(importBatches).all();
  }

  function liveFiles() {
    return database.db
      .select()
      .from(storedFiles)
      .all()
      .filter((file) => file.deletedAt === null);
  }

  async function expectUploadRejected(file: File, code: string, message: string) {
    expect(await rejection(service.upload(userId, file))).toEqual({
      code,
      status: 422,
      message,
    });
    expect(batchRows()).toEqual([]);
    expect(liveFiles()).toEqual([]);
  }

  describe("upload", () => {
    it("returns the staged counts and leaves the batch ready for review", async () => {
      const staged = await service.upload(
        userId,
        csvFile(
          alipayCsv([
            "ALI-RET-1,2026-07-15 12:30:00,Mountain Cafe,Latte,35.80,Expense,Transaction successful,Alipay balance",
            "ALI-RET-2,2026-07-15 13:30:00,Closed shop,Order,12.00,Expense,Transaction closed,Alipay balance",
            "ALI-RET-3,2026-07-15 14:30:00,Broken shop,Order,12.00,Unknown,Transaction successful,Alipay balance",
          ]),
          "july.csv",
        ),
      );

      expect(staged).toEqual({
        batchId: expect.any(String),
        source: "alipay",
        fileName: "july.csv",
        totalCount: 3,
        validCount: 2,
        importedCount: 0,
        createdCount: 0,
        enrichedCount: 0,
        duplicateCount: 0,
        skippedCount: 1,
        failedCount: 1,
      });
      const [batch] = batchRows();
      expect(batch).toMatchObject({
        id: staged.batchId,
        userId,
        source: "alipay",
        status: "reviewing",
        fileId: liveFiles()[0]!.id,
        headerRowNumber: 2,
        detectedHeaders: alipayHeader[1]!.split(","),
        fieldMapping: {
          platformTransactionId: "Alipay transaction ID",
          transactionTime: "Transaction creation time",
          merchantName: "Counterparty",
          description: "Item name",
          amount: "Amount (CNY)",
          type: "Income/Expense",
          status: "Transaction status",
          paymentMethod: "Payment method",
        },
      });
    });

    it("rejects a statement without data rows and removes the stored file", async () => {
      await expectUploadRejected(
        csvFile(alipayCsv([])),
        "NO_DATA_ROWS",
        "没有找到可导入的数据行",
      );
    });

    it("accepts a statement with exactly 10,000 rows", async () => {
      const rows = Array.from(
        { length: 10_000 },
        (_, index) =>
          `ALI-MAX-${index},2026-07-15 12:30:00,Shop,Item,1.00,Unknown,Transaction successful,Alipay balance`,
      );

      const staged = await service.upload(userId, csvFile(alipayCsv(rows)));

      expect(staged).toMatchObject({ totalCount: 10_000, failedCount: 10_000 });
    }, 30_000);

    it("rejects a statement with more than 10,000 rows", async () => {
      const rows = Array.from(
        { length: 10_001 },
        (_, index) =>
          `ALI-MAX-${index},2026-07-15 12:30:00,Shop,Item,1.00,Unknown,Transaction successful,Alipay balance`,
      );

      await expectUploadRejected(
        csvFile(alipayCsv(rows)),
        "TOO_MANY_ROWS",
        "单次最多导入 10,000 行",
      );
    }, 30_000);

    it("removes the batch and the stored file when staging fails, and keeps the failure as it is", async () => {
      database.sqlite.exec(
        "CREATE TRIGGER fail_item_insert BEFORE INSERT ON import_items BEGIN SELECT RAISE(ABORT, 'disk is full'); END;",
      );
      const file = csvFile(
        alipayCsv([
          "ALI-FAIL,2026-07-16 09:00:00,Cedar Coffee,Latte,18.00,Expense,Transaction successful,Alipay balance",
        ]),
      );

      const error = await service.upload(userId, file).catch((caught: unknown) => caught);

      expect(error).not.toBeInstanceOf(ImportServiceError);
      expect(error).toMatchObject({ message: "disk is full" });
      expect(batchRows()).toEqual([]);
      expect(liveFiles()).toEqual([]);
    });

    it("reports undecodable bytes, malformed CSV and missing headers as 422 import errors", async () => {
      await expectUploadRejected(
        csvFile(new Uint8Array([0x61, 0x2c, 0xff, 0x0a])),
        "UNSUPPORTED_ENCODING",
        "无法识别 CSV 编码，请使用 UTF-8 或 GB18030",
      );
      await expectUploadRejected(
        csvFile('Transaction time,Amount\n"2026-07-15,12.00\n'),
        "INVALID_CSV",
        "CSV 第 2 行格式不正确",
      );
      await expectUploadRejected(
        csvFile("just one column\nanother line\n"),
        "NO_SUPPORTED_HEADER",
        "无法识别表头，请检查文件是否包含交易明细",
      );
    });
  });

  describe("row decisions", () => {
    it("posts unique rows, skips closed and exact duplicates, and holds invalid and possible duplicates", async () => {
      insertTransaction("existing-exact", {
        source: "alipay",
        type: "expense",
        amountMinor: 4_200,
        merchantName: "Harbor Bakery",
        transactionTime: "2026-07-16T02:00:00.000Z",
        platformTransactionId: "ALI-DEC-DUP",
      });
      insertTransaction("existing-near", {
        source: "manual",
        type: "expense",
        amountMinor: 2_500,
        merchantName: "Maple Bookshop",
        transactionTime: "2026-07-16T03:00:00.000Z",
      });

      const staged = await service.upload(
        userId,
        csvFile(
          alipayCsv([
            "ALI-DEC-OK,2026-07-16 09:00:00,Cedar Coffee,Latte,18.00,Expense,Transaction successful,Alipay balance",
            "ALI-DEC-DUP,2026-07-16 10:00:00,Harbor Bakery,Bun,42.00,Expense,Transaction successful,Alipay balance",
            "ALI-DEC-NEAR,2026-07-16 11:04:00,Maple Bookshop,Notebook,25.00,Expense,Transaction successful,Alipay balance",
            "ALI-DEC-CLOSED,2026-07-16 12:00:00,Closed shop,Order,9.00,Expense,Transaction closed,Alipay balance",
            "ALI-DEC-BAD,2026-07-16 13:00:00,Broken shop,Order,9.00,Unknown,Transaction successful,Alipay balance",
          ]),
        ),
      );
      const items = service.getReview(userId, staged.batchId).items;

      expect(items.map((item) => item.rowNumber)).toEqual([3, 4, 5, 6, 7]);
      expect(items[0]).toMatchObject({
        decision: "import",
        duplicateStatus: "unique",
        duplicateTransactionId: null,
        duplicateAssessmentDigest: null,
        warnings: [],
        normalizedData: { categoryId: "food", categoryName: "Food" },
      });
      expect(items[1]).toMatchObject({
        decision: "skip",
        duplicateStatus: "duplicate",
        duplicateTransactionId: "existing-exact",
        duplicateAssessmentDigest: null,
        warnings: [{ code: "DUPLICATE_MATCH" }],
      });
      expect(items[2]).toMatchObject({
        decision: "pending",
        duplicateStatus: "possible_duplicate",
        duplicateTransactionId: "existing-near",
        duplicateAssessmentDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
        warnings: [{ code: "DUPLICATE_MATCH" }],
      });
      expect(items[3]).toMatchObject({
        decision: "skip",
        duplicateStatus: "unique",
        warnings: [{ code: "NON_SETTLED_STATUS" }],
        normalizedData: { categoryId: "other" },
      });
      expect(items[4]).toMatchObject({
        decision: "pending",
        duplicateStatus: "unique",
        validationErrors: [{ code: "MISSING_TYPE" }],
        normalizedData: { categoryId: null, categoryName: null },
      });
      expect(staged).toMatchObject({
        totalCount: 5,
        validCount: 4,
        duplicateCount: 2,
        skippedCount: 2,
        failedCount: 1,
      });
    });

    it("marks a repeated platform transaction ID in the same file as a duplicate even when the amount differs", async () => {
      const staged = await service.upload(
        userId,
        csvFile(
          alipayCsv([
            "ALI-REPEAT,2026-07-16 09:00:00,Cedar Coffee,Latte,18.00,Expense,Transaction successful,Alipay balance",
            "ALI-REPEAT,2026-07-16 15:00:00,Cedar Coffee,Mocha,21.00,Expense,Transaction successful,Alipay balance",
            "ALI-OTHER,2026-07-16 16:00:00,Cedar Coffee,Tea,21.00,Expense,Transaction successful,Alipay balance",
          ]),
        ),
      );
      const items = service.getReview(userId, staged.batchId).items;

      expect(
        items.map((item) => [item.duplicateStatus, item.decision]),
      ).toEqual([
        ["unique", "import"],
        ["duplicate", "skip"],
        ["unique", "import"],
      ]);
      expect(
        items[1]!.warnings.map((warning) => [
          warning.code,
          localizeServerMessage(warning.message, "zh"),
        ]),
      ).toEqual([["DUPLICATE_MATCH", "与本批次前面的记录完全相同"]]);
    });

    it("keeps the ledger match for a row the file repeats", async () => {
      insertTransaction("existing-twice", {
        source: "alipay",
        type: "expense",
        amountMinor: 1_800,
        merchantName: "Cedar Coffee",
        transactionTime: "2026-07-16T01:00:00.000Z",
        platformTransactionId: "ALI-TWICE",
      });
      const row =
        "ALI-TWICE,2026-07-16 09:00:00,Cedar Coffee,Latte,18.00,Expense,Transaction successful,Alipay balance";

      const staged = await service.upload(userId, csvFile(alipayCsv([row, row])));
      const items = service.getReview(userId, staged.batchId).items;

      for (const item of items) {
        expect(item).toMatchObject({
          duplicateStatus: "duplicate",
          duplicateTransactionId: "existing-twice",
          decision: "skip",
        });
        expect(
          item.warnings.map((warning) => localizeServerMessage(warning.message, "zh")),
        ).toEqual(["平台交易号完全相同"]);
      }
    });

    it("does not count a closed row as an earlier record of the same transaction", async () => {
      const staged = await service.upload(
        userId,
        csvFile(
          alipayCsv([
            "ALI-REOPENED,2026-07-16 09:00:00,Cedar Coffee,Latte,18.00,Expense,Transaction closed,Alipay balance",
            "ALI-REOPENED,2026-07-16 09:00:00,Cedar Coffee,Latte,18.00,Expense,Transaction successful,Alipay balance",
          ]),
        ),
      );
      const items = service.getReview(userId, staged.batchId).items;

      expect(
        items.map((item) => [item.duplicateStatus, item.decision]),
      ).toEqual([
        ["unique", "skip"],
        ["unique", "import"],
      ]);
    });

    it("marks an identical row without a platform transaction ID in the same file as a duplicate", async () => {
      const staged = await service.upload(
        userId,
        csvFile(
          [
            "Transaction time,Type,Amount,Merchant name,Notes",
            "2026-07-15 12:00:00,expense,12.30,Cedar Coffee,Lunch",
            "2026-07-15 12:00:00,expense,12.30,Cedar Coffee,Lunch",
            "2026-07-15 12:00:00,expense,12.40,Cedar Coffee,Lunch",
          ].join("\n"),
          "generic.csv",
        ),
      );
      const items = service.getReview(userId, staged.batchId).items;

      expect(
        items.map((item) => [item.duplicateStatus, item.decision]),
      ).toEqual([
        ["unique", "import"],
        ["duplicate", "skip"],
        ["unique", "import"],
      ]);
    });

    it.each([200, 205])("stores every row of a %i-row file split into insert chunks", async (rowCount) => {
      const rows = Array.from(
        { length: rowCount },
        (_, index) =>
          `ALI-CHUNK-${index},2026-07-15 12:30:00,Shop,Item,1.00,Unknown,Transaction successful,Alipay balance`,
      );
      const staged = await service.upload(userId, csvFile(alipayCsv(rows)));

      const stored = database.db
        .select({ rowNumber: importItems.rowNumber })
        .from(importItems)
        .where(eq(importItems.batchId, staged.batchId))
        .all()
        .map((item) => item.rowNumber)
        .sort((left, right) => left - right);
      expect(stored).toEqual(
        Array.from({ length: rowCount }, (_, index) => index + 3),
      );
    });
  });

  describe("updateMapping", () => {
    const genericCsv = [
      "When,Direction,Value,Who,Note",
      "2026-07-15 12:00:00,expense,12.30,Test merchant,Lunch",
    ].join("\n");
    const mapping = {
      transactionTime: "When",
      type: "Direction",
      amount: "Value",
      merchantName: "Who",
      description: "Note",
    };

    it("stores the new mapping, restages the rows and reopens the batch for review", async () => {
      const staged = await service.upload(userId, csvFile(genericCsv, "generic.csv"));
      const before = service.getReview(userId, staged.batchId).items[0]!;

      const result = await service.updateMapping(userId, staged.batchId, mapping);

      expect(result).toMatchObject({
        batchId: staged.batchId,
        totalCount: 1,
        validCount: 1,
        failedCount: 0,
      });
      const batch = database.db
        .select()
        .from(importBatches)
        .where(eq(importBatches.id, staged.batchId))
        .get();
      expect(batch).toMatchObject({
        status: "reviewing",
        headerRowNumber: 1,
        detectedHeaders: ["When", "Direction", "Value", "Who", "Note"],
        fieldMapping: mapping,
      });
      const items = service.getReview(userId, staged.batchId).items;
      expect(items).toHaveLength(1);
      expect(items[0]!.id).not.toBe(before.id);
      expect(items[0]).toMatchObject({
        decision: "import",
        validationErrors: [],
        normalizedData: { amountMinor: 1_230, type: "expense" },
      });
    });

    it("reports a batch confirmed while the new mapping was being read", async () => {
      const staged = await service.upload(
        userId,
        csvFile(
          [
            "Transaction time,Type,Amount,Merchant name,Notes",
            "2026-07-15 12:00:00,expense,12.30,Test merchant,Lunch",
          ].join("\n"),
          "generic.csv",
        ),
      );

      const remap = service.updateMapping(userId, staged.batchId, {
        transactionTime: "Transaction time",
        type: "Type",
        amount: "Amount",
        merchantName: "Notes",
      });
      service.confirm(userId, staged.batchId);

      expect(
        await rejection(remap),
      ).toEqual({
        code: "BATCH_CHANGED",
        status: 409,
        message: "导入批次状态已变化，请刷新后重试",
      });
      expect(
        database.db
          .select()
          .from(importBatches)
          .where(eq(importBatches.id, staged.batchId))
          .get(),
      ).toMatchObject({
        status: "completed",
        fieldMapping: { merchantName: "Merchant name" },
      });
      expect(
        database.db.select({ merchantName: transactions.merchantName }).from(transactions).all(),
      ).toEqual([{ merchantName: "Test merchant" }]);
    });

    it("rejects an unknown batch, a non-generic batch, a finished batch and unknown headers", async () => {
      expect(
        await rejection(service.updateMapping(userId, "missing-batch", mapping)),
      ).toEqual({
        code: "BATCH_NOT_FOUND",
        status: 404,
        message: "导入批次不存在",
      });

      const alipay = await service.upload(
        userId,
        csvFile(
          alipayCsv([
            "ALI-MAP,2026-07-15 12:30:00,Cedar Coffee,Latte,18.00,Expense,Transaction successful,Alipay balance",
          ]),
        ),
      );
      expect(
        await rejection(service.updateMapping(userId, alipay.batchId, {})),
      ).toEqual({
        code: "BATCH_NOT_EDITABLE",
        status: 409,
        message: "该批次不能修改字段映射",
      });

      const generic = await service.upload(userId, csvFile(genericCsv, "generic.csv"));
      expect(
        await rejection(service.updateMapping("someone-else", generic.batchId, mapping)),
      ).toEqual({
        code: "BATCH_NOT_FOUND",
        status: 404,
        message: "导入批次不存在",
      });
      expect(
        await rejection(
          service.updateMapping(userId, generic.batchId, {
            ...mapping,
            amount: "Missing header",
          }),
        ),
      ).toEqual({
        code: "INVALID_MAPPING",
        status: 422,
        message: "字段映射包含未知表头",
      });

      await service.updateMapping(userId, generic.batchId, mapping);
      service.confirm(userId, generic.batchId);
      expect(
        await rejection(service.updateMapping(userId, generic.batchId, mapping)),
      ).toEqual({
        code: "BATCH_NOT_EDITABLE",
        status: 409,
        message: "该批次不能修改字段映射",
      });
      expect(
        database.db
          .select({ status: importBatches.status })
          .from(importBatches)
          .where(
            and(
              eq(importBatches.id, generic.batchId),
              eq(importBatches.userId, userId),
            ),
          )
          .get(),
      ).toEqual({ status: "completed" });
    });

    it("reopens the batch when restaging fails and keeps the failure as it is", async () => {
      const staged = await service.upload(userId, csvFile(genericCsv, "generic.csv"));
      database.sqlite.exec(
        "CREATE TRIGGER fail_item_insert BEFORE INSERT ON import_items BEGIN SELECT RAISE(ABORT, 'disk is full'); END;",
      );

      await expect(
        service.updateMapping(userId, staged.batchId, mapping),
      ).rejects.toThrow("disk is full");
      expect(batchRows()).toEqual([
        expect.objectContaining({ id: staged.batchId, status: "reviewing" }),
      ]);

      database.sqlite.exec("DROP TRIGGER fail_item_insert");
      expect(await service.updateMapping(userId, staged.batchId, mapping)).toMatchObject({
        totalCount: 1,
      });
    });

    it("accepts mapped headers of 1 to 160 characters after trimming", () => {
      const header160 = "H".repeat(160);

      expect(
        fieldMappingSchema.parse({ amount: "  Amount  ", merchantName: header160 }),
      ).toEqual({ amount: "Amount", merchantName: header160 });
      for (const header of ["", "   ", "H".repeat(161)]) {
        expect(fieldMappingSchema.safeParse({ amount: header }).success).toBe(false);
      }
    });
  });
});
