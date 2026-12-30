import { eq, isNotNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { utils, write } from "xlsx";

import {
  categories,
  importBatches,
  importItems,
  postingConfirmations,
  transactionRevisions,
  transactions,
} from "@/db/schema";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import { createLocalFileStorage } from "@/services/file-storage-service";
import { createImportService } from "@/services/import-service";
import { createLedgerTransactionService } from "@/services/ledger-transaction";
import { stagedCandidateFacts } from "@/services/ledger-transaction/staged-outcome";
import {
  insertTransaction,
  refusal,
  stageRows,
  useTemporaryStorage,
  validRow,
} from "@/services/import-service/test-support";
import { createTestDatabase, insertCategory, insertUser, type TestDatabase } from "@/test/database";

const userId = "posting-user";
const otherUserId = "other-posting-user";

describe("import posting confirmation", () => {
  let database: TestDatabase;
  let removeStorage: () => Promise<void>;
  let service: ReturnType<typeof createImportService>;

  beforeEach(async () => {
    database = createTestDatabase();
    for (const id of [userId, otherUserId]) insertUser(database.db, { id });
    insertCategory(database.db, { id: "food", userId, name: "Food", kind: "expense", isSystem: true });
    insertCategory(database.db, { id: "other", userId, name: "Other", kind: "both", isSystem: true, sortOrder: 1 });
    insertCategory(database.db, { id: "hobby", userId, name: "Hobby", kind: "expense", sortOrder: 2 });
    removeStorage = await useTemporaryStorage();
    service = createImportService(
      database.db,
      createLocalFileStorage(database.db),
    );
  });

  const stage = (rows: string[]) => stageRows(service, userId, rows);

  /** Rows with different amounts, so none looks like a duplicate of another. */
  const distinctRows = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      validRow(`ALI-BULK-${index}`, "2026-07-16 09:00:00", "Cedar Coffee", `${index + 1}.00`),
    );

  afterEach(async () => {
    database.sqlite.close();
    await removeStorage();
  });

  function batchRow(batchId: string) {
    return database.db
      .select()
      .from(importBatches)
      .where(eq(importBatches.id, batchId))
      .get()!;
  }

  function importedTransactions() {
    return database.db
      .select()
      .from(transactions)
      .where(isNotNull(transactions.importBatchId))
      .all();
  }

  function confirmError(batchId: string, owner = userId) {
    return refusal(() => service.confirm(owner, batchId));
  }

  describe("a payment that was voided before", () => {
    const paidRow = validRow("ALI-VOIDED-1", "2026-07-16 09:00:00", "Cedar Coffee", "18.00");
    const otherRow = validRow("ALI-OTHER-1", "2026-07-16 10:00:00", "Maple Bookshop", "25.50");

    function voidImported(platformTransactionId: string, operationId: string) {
      const current = importedTransactions().find(
        (row) => row.platformTransactionId === platformTransactionId && !row.voidedAt,
      )!;
      createLedgerTransactionService(database.db).voidTransaction(userId, {
        operationId,
        targets: [{ transactionId: current.id, expectedRevisionId: current.currentRevisionId! }],
      });
      return current.id;
    }

    it("posts again with the rest of the file and says it was voided", async () => {
      service.confirm(userId, (await stage([paidRow])).batchId);
      const voidedId = voidImported("ALI-VOIDED-1", "void-import-1");

      const { batchId, items } = await stage([paidRow, otherRow]);

      expect(items.map(({ duplicateStatus, decision }) => ({ duplicateStatus, decision }))).toEqual([
        { duplicateStatus: "unique", decision: "import" },
        { duplicateStatus: "unique", decision: "import" },
      ]);
      expect(items[0]!.warnings.map((warning) => localizeServerMessage(warning.message, "zh"))).toEqual([
        "这笔交易之前记过账，后来作废了。导入会重新记账",
      ]);
      expect(items[1]!.warnings).toEqual([]);
      expect(service.confirm(userId, batchId).batch).toMatchObject({ status: "completed", createdCount: 2 });
      const copies = importedTransactions().filter((row) => row.platformTransactionId === "ALI-VOIDED-1");
      expect(copies).toHaveLength(2);
      expect(copies.find((row) => row.id === voidedId)!.voidedAt).not.toBeNull();
      expect(copies.find((row) => row.id !== voidedId)!.voidedAt).toBeNull();
    });

    it("still counts a repeated ID as a duplicate once the payment is posted again", async () => {
      service.confirm(userId, (await stage([paidRow])).batchId);
      voidImported("ALI-VOIDED-1", "void-import-1");
      service.confirm(userId, (await stage([paidRow])).batchId);

      const { items } = await stage([paidRow]);
      expect(items[0]).toMatchObject({ duplicateStatus: "duplicate", decision: "skip" });
      expect(items[0]!.warnings.map((warning) => warning.code)).toEqual(["DUPLICATE_MATCH"]);
      const active = importedTransactions().find((row) => !row.voidedAt)!;
      expect(() =>
        database.db.insert(transactions).values({ ...active, id: "second-active" }).run(),
      ).toThrow(/UNIQUE constraint failed/);

      voidImported("ALI-VOIDED-1", "void-import-2");
      expect(service.confirm(userId, (await stage([paidRow])).batchId).batch.createdCount).toBe(1);
      expect(importedTransactions().filter((row) => row.voidedAt)).toHaveLength(2);
    });

    it("does not post a row the user skips after reading that it was voided", async () => {
      service.confirm(userId, (await stage([paidRow])).batchId);
      voidImported("ALI-VOIDED-1", "void-import-1");
      const { batchId, items } = await stage([paidRow, otherRow]);
      service.setItemDecision(userId, batchId, items[0]!.id, "skip");

      service.confirm(userId, batchId);
      expect(importedTransactions().filter((row) => !row.voidedAt)).toMatchObject([
        { platformTransactionId: "ALI-OTHER-1" },
      ]);
    });
  });

  describe("posting", () => {
    it("posts approved rows with file provenance and completes the batch", async () => {
      const { batchId, items } = await stage([
        validRow("ALI-POST-1", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
        "ALI-POST-2,2026-07-16 10:00:00,Maple Bookshop,Notebook,25.50,Expense,Paid,Credit card",
      ]);
      const { fileId } = batchRow(batchId);

      const review = service.confirm(userId, batchId);

      expect(review.batch).toMatchObject({
        status: "completed",
        completedAt: expect.any(String),
        importedCount: 2,
        createdCount: 2,
        duplicateCount: 0,
        skippedCount: 0,
        failedCount: 0,
      });
      expect(batchRow(batchId)).toMatchObject({
        status: "completed",
        createdCount: 2,
        confirmationVersion: 1,
      });
      const posted = database.db
        .select()
        .from(transactions)
        .where(eq(transactions.platformTransactionId, "ALI-POST-2"))
        .get()!;
      expect(posted).toMatchObject({
        userId,
        type: "expense",
        amountMinor: 2_550,
        currency: "CNY",
        merchantName: "Maple Bookshop",
        description: "Notebook",
        categoryId: "other",
        transactionTime: "2026-07-16T02:00:00.000Z",
        paymentMethod: "Credit card",
        source: "alipay",
        status: "Paid",
        originalFileId: fileId,
        importBatchId: batchId,
        duplicateStatus: "unique",
        revisionNumber: 1,
      });
      expect(
        database.db
          .select()
          .from(transactionRevisions)
          .where(eq(transactionRevisions.transactionId, posted.id))
          .get(),
      ).toMatchObject({
        kind: "posting",
        provenanceSnapshot: {
          kind: "file_import",
          importItemId: items[1]!.id,
          batchId,
          fileId,
          platform: "alipay",
          platformTransactionId: "ALI-POST-2",
          platformStatus: "Paid",
        },
      });
      expect(review.items[1]).toMatchObject({
        resultCode: "IMPORTED",
        resultTransactionId: posted.id,
      });
      expect(database.db.select().from(postingConfirmations).all()).toEqual([
        expect.objectContaining({
          confirmationId: `file-import:${batchId}`,
          version: 1,
          status: "completed",
          postedCount: 2,
        }),
      ]);
    });

    it("posts every row of a statement with more than 500 rows", async () => {
      const { batchId } = await stage(distinctRows(501));

      expect(service.confirm(userId, batchId).batch).toMatchObject({
        status: "completed",
        totalCount: 501,
        importedCount: 501,
        createdCount: 501,
      });
      expect(importedTransactions()).toHaveLength(501);
    });

    it("posts a refunded WeChat purchase as the expense its refund row takes back", async () => {
      const { batchId } = await service.upload(
        userId,
        new File(
          [
            [
              "微信支付账单明细",
              "交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号",
              "2026-07-15 12:00:00,商户消费,示例书店,图书,支出,¥100.00,零钱,已全额退款,WX-1",
              "2026-07-16 09:00:00,示例书店-退款,示例书店,/,收入,¥100.00,零钱,已全额退款,WX-2",
            ].join("\n"),
          ],
          "wechat.csv",
          { type: "text/csv" },
        ),
      );
      service.confirm(userId, batchId);

      expect(
        database.db
          .select({ type: transactions.type, amountMinor: transactions.amountMinor })
          .from(transactions)
          .orderBy(transactions.transactionTime)
          .all(),
      ).toEqual([
        { type: "expense", amountMinor: 10_000 },
        { type: "refund", amountMinor: 10_000 },
      ]);
    });

    it("posts every payment of a workbook whose IDs are numbers", async () => {
      const sheet = utils.aoa_to_sheet([
        ["交易时间", "收/支", "金额", "交易对方", "交易号"],
        ["2026-07-15 12:00:00", "支出", 12.56, "Cedar Coffee", 2_026_071_500_001],
        ["2026-07-16 12:00:00", "支出", 30, "Harbor Books", 2_026_071_500_002],
      ]);
      sheet.C2!.z = "0";
      const workbook = utils.book_new();
      utils.book_append_sheet(workbook, sheet, "Sheet1");
      const bytes = write(workbook, { type: "buffer", bookType: "xlsx" });
      const { batchId } = await service.upload(userId, new File([bytes], "ledger.xlsx"));
      service.confirm(userId, batchId);

      expect(
        importedTransactions().map((row) => [row.amountMinor, row.platformTransactionId]),
      ).toEqual([
        [1_256, "2026071500001"],
        [3_000, "2026071500002"],
      ]);
    });

    it("posts every payment of a CSV whose IDs a spreadsheet shortened", async () => {
      const { batchId } = await stage([
        validRow("2.02607E+27", "2026-07-15 12:00:00", "Cedar Coffee", "18.00"),
        validRow("2.02607E+27", "2026-07-16 12:00:00", "Harbor Books", "30.00"),
      ]);
      service.confirm(userId, batchId);

      expect(
        importedTransactions().map((row) => [row.amountMinor, row.platformTransactionId]),
      ).toEqual([
        [1_800, null],
        [3_000, null],
      ]);
    });

    it("does not post a payment of the current Alipay export again after its merchant was amended", async () => {
      const upload = () =>
        service.upload(
          userId,
          new File(
            [
              [
                "支付宝账户：demo@example.com",
                "交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注,",
                "2026-07-15 12:00:00,日用百货,雪松咖啡,/,拿铁,支出,18.00,余额,交易成功,2026071522001\t,T1\t,,",
              ].join("\n"),
            ],
            "alipay.csv",
            { type: "text/csv" },
          ),
        );
      service.confirm(userId, (await upload()).batchId);
      const [posted] = importedTransactions();
      createLedgerTransactionService(database.db).amendTransaction(userId, {
        transactionId: posted!.id,
        expectedRevisionId: posted!.currentRevisionId!,
        operationId: "amend-merchant",
        facts: { ...stagedCandidateFacts(posted!), merchantName: "Cedar Coffee" },
        learnCategoryRule: false,
      });
      service.confirm(userId, (await upload()).batchId);

      expect(importedTransactions()).toMatchObject([
        { merchantName: "Cedar Coffee", platformTransactionId: "2026071522001" },
      ]);
    });

    it("counts each confirmation outcome on the completed batch", async () => {
      insertTransaction(database.db, userId, "existing-exact", {
        source: "alipay",
        amountMinor: 4_200,
        merchantName: "Harbor Bakery",
        transactionTime: "2026-07-16T02:00:00.000Z",
        platformTransactionId: "ALI-MIX-DUP",
      });
      insertTransaction(database.db, userId, "existing-near", {
        source: "manual",
        amountMinor: 2_500,
        merchantName: "Maple Bookshop",
        transactionTime: "2026-07-16T03:00:00.000Z",
      });
      const { batchId, items } = await stage([
        validRow("ALI-MIX-OK", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
        validRow("ALI-MIX-DUP", "2026-07-16 10:00:00", "Harbor Bakery", "42.00"),
        validRow("ALI-MIX-NEAR-1", "2026-07-16 11:02:00", "Maple Bookshop", "25.00"),
        validRow("ALI-MIX-NEAR-2", "2026-07-16 11:04:00", "Maple Bookshop", "25.00"),
        validRow("ALI-MIX-USER", "2026-07-16 12:00:00", "Pine Diner", "30.00"),
        `ALI-MIX-BAD,2026-07-16 13:00:00,Broken shop,Item,9.00,Unknown,Transaction successful,Alipay balance`,
      ]);
      expect(batchRow(batchId)).toMatchObject({
        totalCount: 6,
        validCount: 5,
        createdCount: 0,
        enrichedCount: 0,
        duplicateCount: 3,
        skippedCount: 1,
        failedCount: 1,
      });
      service.setItemDecision(userId, batchId, items[2]!.id, "skip");
      service.setItemDecision(userId, batchId, items[3]!.id, "import_anyway");
      service.setItemDecision(userId, batchId, items[4]!.id, "skip");
      service.setItemDecision(userId, batchId, items[5]!.id, "skip");

      const review = service.confirm(userId, batchId);

      expect(review.items.map((item) => item.resultCode)).toEqual([
        "IMPORTED",
        "SKIPPED_DUPLICATE",
        "SKIPPED_POSSIBLE_DUPLICATE",
        "IMPORTED",
        "SKIPPED_BY_USER",
        "SKIPPED_INVALID",
      ]);
      expect(review.batch).toMatchObject({
        totalCount: 6,
        validCount: 5,
        importedCount: 2,
        createdCount: 2,
        enrichedCount: 0,
        duplicateCount: 2,
        skippedCount: 1,
        failedCount: 1,
      });
      expect(batchRow(batchId)).toMatchObject({
        importedCount: 2,
        duplicateCount: 2,
        skippedCount: 1,
        failedCount: 1,
      });
    });

    it("completes with no new transactions when every row is skipped", async () => {
      const { batchId, items } = await stage([
        validRow("ALI-ALL-SKIP", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
      ]);
      service.setItemDecision(userId, batchId, items[0]!.id, "skip");

      const review = service.confirm(userId, batchId);

      expect(review.batch).toMatchObject({
        status: "completed",
        importedCount: 0,
        skippedCount: 1,
      });
      expect(review.items[0]).toMatchObject({
        resultCode: "SKIPPED_BY_USER",
        resultTransactionId: null,
      });
      expect(importedTransactions()).toEqual([]);
    });
  });

  describe("refusals", () => {
    it("refuses unknown batches, other users and batches that are not in review", async () => {
      const { batchId } = await stage([
        validRow("ALI-REF", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
      ]);

      expect(confirmError("missing-batch")).toEqual({
        code: "BATCH_NOT_FOUND",
        status: 404,
        message: "导入批次不存在",
      });
      expect(confirmError(batchId, otherUserId)).toEqual({
        code: "BATCH_NOT_FOUND",
        status: 404,
        message: "导入批次不存在",
      });

      for (const status of ["parsing", "committing"] as const) {
        database.db
          .update(importBatches)
          .set({ status })
          .where(eq(importBatches.id, batchId))
          .run();
        expect(confirmError(batchId)).toEqual({
          code: "BATCH_NOT_CONFIRMABLE",
          status: 409,
          message: "该批次不能确认",
        });
      }
      expect(importedTransactions()).toEqual([]);
    });

    it("lists up to three unresolved invalid rows and counts the rest", async () => {
      const invalid = (id: string, time: string) =>
        `${id},${time},Broken shop,Item,9.00,Unknown,Transaction successful,Alipay balance`;
      const { batchId, items } = await stage([
        `ALI-INV-1,not a time,Broken shop,Item,9.00,Unknown,Transaction successful,Alipay balance`,
        invalid("ALI-INV-2", "2026-07-16 10:00:00"),
        invalid("ALI-INV-3", "2026-07-16 11:00:00"),
        invalid("ALI-INV-4", "2026-07-16 12:00:00"),
        validRow("ALI-INV-OK", "2026-07-16 13:00:00", "Cedar Coffee", "18.00"),
      ]);

      expect(confirmError(batchId)).toEqual({
        code: "UNRESOLVED_INVALID_ITEMS",
        status: 422,
        message:
          "第 3 行：无法判断交易类型，交易时间缺失或格式不正确；第 4 行：无法判断交易类型；第 5 行：无法判断交易类型；另有 1 行。请手动修正或选择跳过",
      });

      service.setItemDecision(userId, batchId, items[0]!.id, "skip");
      expect(confirmError(batchId).message).toBe(
        "第 4 行：无法判断交易类型；第 5 行：无法判断交易类型；第 6 行：无法判断交易类型。请手动修正或选择跳过",
      );

      for (const item of items.slice(1, 4)) {
        service.setItemDecision(userId, batchId, item.id, "skip");
      }
      expect(service.confirm(userId, batchId).batch).toMatchObject({
        status: "completed",
        importedCount: 1,
        failedCount: 4,
      });
    });

    it("refuses rows whose enrichment conflict or staged facts were never resolved", async () => {
      const { batchId, items } = await stage([
        validRow("ALI-GUARD", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
        validRow("ALI-GUARD-OK", "2026-07-16 11:00:00", "Maple Bookshop", "25.00"),
      ]);
      const itemId = items[0]!.id;

      database.db
        .update(importItems)
        .set({
          enrichmentData: {
            status: "conflict",
            targetKind: "transaction",
            targetId: "some-transaction",
            captureId: "some-capture",
            targetVersion: "some-revision",
            immutable: {
              amountMinor: 1_800,
              currency: "CNY",
              transactionTime: "2026-07-16T01:00:00.000Z",
            },
            current: { merchantName: "Mine", description: null, paymentMethod: null, categoryId: null },
            proposed: { merchantName: "Cedar Coffee", description: null, paymentMethod: null, categoryId: null },
            conflicts: ["merchantName"],
            resolutions: {},
          },
        })
        .where(eq(importItems.id, itemId))
        .run();
      expect(confirmError(batchId)).toEqual({
        code: "UNRESOLVED_ENRICHMENT_CONFLICT",
        status: 409,
        message: "仍有账单补全冲突需要逐项选择",
      });

      database.db
        .update(importItems)
        .set({
          enrichmentData: null,
          normalizedData: {
            ...(items[0]!.normalizedData as Record<string, unknown>),
            amountMinor: 0,
          },
        })
        .where(eq(importItems.id, itemId))
        .run();
      expect(confirmError(batchId)).toEqual({
        code: "ITEM_HAS_ERRORS",
        status: 422,
        message: "仍有无效记录需要修正",
      });

      database.db
        .update(importItems)
        .set({ normalizedData: { amount: "18.00" } })
        .where(eq(importItems.id, itemId))
        .run();
      expect(confirmError(batchId)).toEqual({
        code: "ITEM_HAS_ERRORS",
        status: 422,
        message: "仍有无效记录需要修正",
      });
      expect(importedTransactions()).toEqual([]);
      expect(batchRow(batchId).status).toBe("reviewing");
    });

    it("refuses staged currencies that are not upper-case three-letter codes and posts the canonical one", async () => {
      const { batchId, items } = await stage([
        validRow("ALI-CUR", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
      ]);
      const stageCurrency = (currency: string) =>
        database.db
          .update(importItems)
          .set({
            normalizedData: {
              ...(items[0]!.normalizedData as Record<string, unknown>),
              currency,
            },
          })
          .where(eq(importItems.id, items[0]!.id))
          .run();

      for (const currency of ["cny", " CNY", "CNY ", "CNYX"]) {
        stageCurrency(currency);
        expect(confirmError(batchId)).toEqual({
          code: "ITEM_HAS_ERRORS",
          status: 422,
          message: "仍有无效记录需要修正",
        });
      }
      expect(importedTransactions()).toEqual([]);

      stageCurrency("CNY");
      service.confirm(userId, batchId);
      expect(importedTransactions()).toEqual([
        expect.objectContaining({ amountMinor: 1_800, currency: "CNY" }),
      ]);
    });

    it("refuses while any possible duplicate still waits for a decision", async () => {
      insertTransaction(database.db, userId, "existing-pending", {
        source: "manual",
        amountMinor: 2_500,
        merchantName: "Maple Bookshop",
        transactionTime: "2026-07-16T02:02:00.000Z",
      });
      const { batchId, items } = await stage([
        validRow("ALI-READY", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
        validRow("ALI-PENDING", "2026-07-16 10:00:00", "Maple Bookshop", "25.00"),
      ]);
      expect(items.map((item) => item.decision)).toEqual(["import", "pending"]);

      expect(confirmError(batchId)).toEqual({
        code: "UNRESOLVED_DUPLICATES",
        status: 409,
        message: "仍有疑似重复的记录需要处理",
      });
      expect(importedTransactions()).toEqual([]);

      service.setItemDecision(userId, batchId, items[1]!.id, "skip");
      expect(service.confirm(userId, batchId).batch).toMatchObject({
        status: "completed",
        createdCount: 1,
      });
    });

    it("posts a staged time written with a UTC offset as the same instant", async () => {
      const { batchId, items } = await stage([
        validRow("ALI-OFFSET", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
      ]);
      database.db
        .update(importItems)
        .set({
          normalizedData: {
            ...(items[0]!.normalizedData as Record<string, unknown>),
            transactionTime: "2026-07-16T09:30:00+08:00",
          },
        })
        .where(eq(importItems.id, items[0]!.id))
        .run();

      service.confirm(userId, batchId);
      expect(importedTransactions()).toEqual([
        expect.objectContaining({ transactionTime: "2026-07-16T01:30:00.000Z" }),
      ]);
    });
  });

  describe("final duplicate review", () => {
    it("posts nothing from a statement with more than 500 rows when the last row needs review", async () => {
      const { batchId } = await stage(distinctRows(501));
      insertTransaction(database.db, userId, "manual-late", {
        source: "manual",
        amountMinor: 50_100,
        merchantName: "Cedar Coffee",
        transactionTime: "2026-07-16T01:02:00.000Z",
      });

      expect(confirmError(batchId).code).toBe("UNRESOLVED_DUPLICATES");
      expect(importedTransactions()).toEqual([]);
      expect(database.db.select().from(postingConfirmations).all()).toEqual([]);
      expect(batchRow(batchId)).toMatchObject({ status: "reviewing", importedCount: 0 });
      expect(service.getReview(userId, batchId).decisionCounts).toMatchObject({
        pending: 1,
        import: 500,
      });
    });

    it("points a row that matches another row of the same batch at that row", async () => {
      const { batchId, items } = await stage([
        validRow("ALI-PAIR-1", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
        validRow("ALI-PAIR-2", "2026-07-16 09:02:00", "Cedar Coffee", "18.00"),
      ]);
      expect(items.map((item) => item.duplicateStatus)).toEqual(["unique", "possible_duplicate"]);

      expect(confirmError(batchId).code).toBe("UNRESOLVED_DUPLICATES");
      const reviewed = service.getReview(userId, batchId).items;
      expect(reviewed[0]).toMatchObject({ duplicateStatus: "unique", warnings: [] });
      expect(reviewed[1]).toMatchObject({
        duplicateStatus: "possible_duplicate",
        decision: "pending",
      });
      expect(
        reviewed[1]!.warnings.map((warning) => ({
          ...warning,
          message: localizeServerMessage(warning.message, "zh"),
        })),
      ).toEqual([
        {
          code: "DUPLICATE_MATCH",
          message: "可能与本批次第 3 行是同一笔交易",
          matchedItemId: items[0]!.id,
          matchedRowNumber: 3,
        },
      ]);
      expect(service.getNextUnresolvedDuplicate(userId, batchId)).toMatchObject({
        item: { id: items[1]!.id },
        matchedItem: { id: items[0]!.id, rowNumber: 3 },
      });

      service.setItemDecision(userId, batchId, items[1]!.id, "import_anyway");
      service.confirm(userId, batchId);
      expect(importedTransactions()).toHaveLength(2);
    });

    it("returns rows that became possible duplicates to review with the reason and bumps the confirmation version", async () => {
      const { batchId, items } = await stage([
        validRow("ALI-FINAL-1", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
        validRow("ALI-FINAL-2", "2026-07-16 10:00:00", "Maple Bookshop", "25.00"),
      ]);
      insertTransaction(database.db, userId, "late-near", {
        source: "manual",
        amountMinor: 2_500,
        merchantName: "Maple Bookshop",
        transactionTime: "2026-07-16T02:05:00.000Z",
      });

      expect(confirmError(batchId)).toEqual({
        code: "UNRESOLVED_DUPLICATES",
        status: 409,
        message: "最终核对发现新的疑似重复，请重新选择处理方式",
      });
      expect(batchRow(batchId)).toMatchObject({
        status: "reviewing",
        confirmationVersion: 2,
      });
      expect(importedTransactions()).toEqual([]);
      expect(database.db.select().from(postingConfirmations).all()).toEqual([]);
      const reviewed = service.getReview(userId, batchId).items;
      expect(reviewed[0]).toMatchObject({
        decision: "import",
        duplicateStatus: "unique",
        warnings: [],
      });
      expect(reviewed[1]).toMatchObject({
        id: items[1]!.id,
        decision: "pending",
        duplicateStatus: "possible_duplicate",
        duplicateTransactionId: "late-near",
        duplicateAssessmentDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      });
      expect(
        reviewed[1]!.warnings.map((warning) => ({
          ...warning,
          message: localizeServerMessage(warning.message, "zh"),
        })),
      ).toEqual([
        {
          code: "DUPLICATE_MATCH",
          message: "金额和商户相同，交易时间相差不超过 5 分钟",
        },
      ]);

      service.setItemDecision(userId, batchId, items[1]!.id, "import_anyway");
      const review = service.confirm(userId, batchId);

      expect(review.batch).toMatchObject({ status: "completed", createdCount: 2 });
      expect(database.db.select().from(postingConfirmations).all()).toEqual([
        expect.objectContaining({ version: 2, postedCount: 2 }),
      ]);
      const overridden = database.db
        .select()
        .from(transactions)
        .where(eq(transactions.platformTransactionId, "ALI-FINAL-2"))
        .get()!;
      expect(overridden.duplicateStatus).toBe("possible_duplicate");
      expect(
        database.db
          .select()
          .from(transactionRevisions)
          .where(eq(transactionRevisions.transactionId, overridden.id))
          .get(),
      ).toMatchObject({
        duplicateOverride: {
          assessmentDigest: reviewed[1]!.duplicateAssessmentDigest,
        },
        duplicateAssessment: {
          status: "possible_duplicate",
          matchedTransactionId: "late-near",
          reasonCode: "same_amount_merchant_near_time",
        },
      });
    });

    it("explains a platform transaction ID already posted from another source", async () => {
      const { batchId } = await stage([
        validRow("ALI-SHARED-ID", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
      ]);
      insertTransaction(database.db, userId, "wechat-same-id", {
        source: "wechat",
        amountMinor: 9_900,
        merchantName: "Elsewhere",
        transactionTime: "2026-07-10T00:00:00.000Z",
        platformTransactionId: "ALI-SHARED-ID",
      });

      expect(confirmError(batchId).code).toBe("UNRESOLVED_DUPLICATES");

      const reviewed = service.getReview(userId, batchId).items;
      expect(reviewed[0]).toMatchObject({
        duplicateStatus: "possible_duplicate",
        duplicateTransactionId: "wechat-same-id",
        decision: "pending",
      });
      expect(
        reviewed[0]!.warnings.map((warning) =>
          localizeServerMessage(warning.message, "zh"),
        ),
      ).toEqual(["平台交易号相同，但来自不同的导入来源"]);
    });

    it("replaces the staged duplicate warning when the final review finds another match", async () => {
      insertTransaction(database.db, userId, "first-near", {
        source: "manual",
        amountMinor: 2_500,
        merchantName: "Maple Bookshop",
        transactionTime: "2026-07-16T02:03:00.000Z",
      });
      const { batchId, items } = await stage([
        validRow("ALI-REMATCH", "2026-07-16 10:00:00", "Maple Bookshop", "25.00"),
      ]);
      expect(items[0]).toMatchObject({
        duplicateStatus: "possible_duplicate",
        duplicateTransactionId: "first-near",
      });
      service.setItemDecision(userId, batchId, items[0]!.id, "import_anyway");
      database.db
        .update(transactions)
        .set({ voidedAt: "2026-07-16T05:00:00.000Z" })
        .where(eq(transactions.id, "first-near"))
        .run();
      insertTransaction(database.db, userId, "second-near", {
        source: "manual",
        amountMinor: 2_500,
        merchantName: "Maple Bookshop",
        transactionTime: "2026-07-16T01:58:00.000Z",
      });

      expect(confirmError(batchId).code).toBe("UNRESOLVED_DUPLICATES");
      const [item] = service.getReview(userId, batchId).items;
      expect(item).toMatchObject({
        decision: "pending",
        duplicateTransactionId: "second-near",
      });
      expect(
        item!.warnings.map((warning) => [
          warning.code,
          localizeServerMessage(warning.message, "zh"),
        ]),
      ).toEqual([["DUPLICATE_MATCH", "金额和商户相同，交易时间相差不超过 5 分钟"]]);
    });

    it("keeps a row's own warnings and falls back to a generic reason", async () => {
      const { batchId } = await stage([
        "ALI-NO-MERCHANT,2026-07-16 10:00:00,,Item,25.00,Expense,Transaction successful,Alipay balance",
      ]);
      insertTransaction(database.db, userId, "near-no-merchant", {
        source: "manual",
        amountMinor: 2_500,
        merchantName: "Pine Diner",
        transactionTime: "2026-07-16T02:00:20.000Z",
      });

      expect(confirmError(batchId).code).toBe("UNRESOLVED_DUPLICATES");

      const [item] = service.getReview(userId, batchId).items;
      expect(item).toMatchObject({
        duplicateStatus: "possible_duplicate",
        duplicateTransactionId: "near-no-merchant",
        decision: "pending",
      });
      expect(
        item!.warnings.map((warning) => [
          warning.code,
          localizeServerMessage(warning.message, "zh"),
        ]),
      ).toEqual([
        ["MISSING_MERCHANT", "商户名称为空，建议导入前补充"],
        ["DUPLICATE_MATCH", "最终核对发现疑似重复"],
      ]);
    });

    it("flags a staged category that no longer fits the row as an invalid field", async () => {
      const { batchId, items } = await stage([
        validRow("ALI-HOBBY", "2026-07-16 09:00:00", "Cedar Coffee", "18.00"),
        validRow("ALI-FINE", "2026-07-16 10:00:00", "Maple Bookshop", "25.00"),
      ]);
      service.updateItem(userId, batchId, items[0]!.id, {
        type: "expense",
        amount: "18.00",
        currency: "CNY",
        merchantName: "Cedar Coffee",
        description: "Item",
        categoryId: "hobby",
        transactionTime: "2026-07-16T01:00:00.000Z",
        paymentMethod: "Alipay balance",
        platformTransactionId: "ALI-HOBBY",
        status: "Transaction successful",
        decision: "import",
      });
      database.db
        .update(categories)
        .set({ kind: "income" })
        .where(eq(categories.id, "hobby"))
        .run();

      const refused = {
        code: "UNRESOLVED_INVALID_ITEMS",
        status: 422,
        message: localizeServerMessage(
          "Row 3: Selected category is missing or incompatible with this transaction type. Correct it manually or skip",
          "zh",
        ),
      };
      expect(confirmError(batchId)).toEqual(refused);
      expect(confirmError(batchId)).toEqual(refused);
      expect(importedTransactions()).toEqual([]);
      expect(batchRow(batchId)).toMatchObject({
        status: "reviewing",
        confirmationVersion: 1,
        totalCount: 2,
        validCount: 1,
      });
      const reviewAfter = service.getReview(userId, batchId);
      const [flagged, untouched] = reviewAfter.items;
      expect(reviewAfter.issueCounts.unresolvedInvalid).toBe(1);
      expect(service.getNextUnresolvedError(userId, batchId)?.id).toBe(flagged!.id);
      expect(flagged).toMatchObject({
        decision: "pending",
        duplicateStatus: "unique",
        validationErrors: [
          {
            field: "categoryId",
            code: "INVALID_CATEGORY",
            message:
              "Selected category is missing or incompatible with this transaction type",
          },
        ],
      });
      expect(untouched).toMatchObject({ decision: "import", validationErrors: [] });

      service.setItemDecision(userId, batchId, flagged!.id, "skip");
      const review = service.confirm(userId, batchId);
      expect(review.items.map((item) => item.resultCode)).toEqual([
        "SKIPPED_INVALID",
        "IMPORTED",
      ]);
    });
  });
});
