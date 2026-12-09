import path from "node:path";

import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createDatabase } from "@/db/client";
import {
  categories,
  importBatches,
  importItems,
  notificationCaptures,
  postingConfirmationItems,
  recognitionItems,
  recognitionJobs,
  storedFiles,
  transactionRevisions,
  transactions,
  users,
} from "@/db/schema";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import {
  createLedgerTransactionService,
  LedgerTransactionError,
  type PostingConfirmationCommand,
} from "@/services/ledger-transaction";

type Item = PostingConfirmationCommand["items"][number];
type Facts = Item["candidate"]["facts"];
type Provenance = Item["candidate"]["provenance"];

const seededAt = "2026-07-16T00:00:00.000Z";

const facts: Facts = {
  type: "expense",
  amountMinor: 3580,
  currency: "CNY",
  merchantName: "Mountain Cafe",
  description: "Latte",
  categoryId: "food-a",
  transactionTime: "2026-07-16T04:30:00.000Z",
  paymentMethod: "Alipay balance",
};

type ItemChange = {
  sourceItemRef?: string;
  decision?: Item["decision"];
  facts?: Partial<Facts>;
  provenance?: Record<string, unknown>;
};

function withChange(base: Item, change: ItemChange): Item {
  return {
    sourceItemRef: change.sourceItemRef ?? base.sourceItemRef,
    decision: change.decision ?? base.decision,
    candidate: {
      facts: { ...base.candidate.facts, ...change.facts },
      provenance: {
        ...base.candidate.provenance,
        ...change.provenance,
      } as Provenance,
    },
  };
}

describe("Posting Confirmation source references", () => {
  let database: ReturnType<typeof createDatabase>;
  let ledger: ReturnType<typeof createLedgerTransactionService>;
  let confirmations = 0;

  function confirm(userId: string, item: Item) {
    confirmations += 1;
    return ledger.confirmPosting(userId, {
      identity: { id: `confirmation-${confirmations}`, version: 1 },
      items: [item],
    });
  }

  /** The code and the message a Chinese-language client shows for a rejection. */
  function rejectionOf(userId: string, item: Item) {
    try {
      confirm(userId, item);
    } catch (error) {
      if (!(error instanceof LedgerTransactionError)) throw error;
      return {
        code: error.code,
        status: error.status,
        message: localizeServerMessage(error.message, "zh"),
      };
    }
    throw new Error("expected the confirmation to be rejected");
  }

  function postedRows(result: ReturnType<typeof confirm>) {
    if (result.status !== "completed") {
      throw new Error(`expected completed confirmation, got ${result.status}`);
    }
    const outcome = result.items[0]!;
    expect(outcome.outcome).toBe("posted");
    return {
      transaction: database.db
        .select()
        .from(transactions)
        .where(eq(transactions.id, outcome.transactionId!))
        .get(),
      revision: database.db
        .select()
        .from(transactionRevisions)
        .where(eq(transactionRevisions.id, outcome.revisionId!))
        .get(),
      audit: database.db
        .select()
        .from(postingConfirmationItems)
        .where(eq(postingConfirmationItems.resultTransactionId, outcome.transactionId!))
        .get(),
    };
  }

  function nothingPosted() {
    expect(database.db.select().from(transactions).all()).toEqual([]);
    expect(database.db.select().from(transactionRevisions).all()).toEqual([]);
  }

  beforeEach(() => {
    confirmations = 0;
    database = createDatabase(":memory:");
    migrate(database.db, {
      migrationsFolder: path.resolve(process.cwd(), "drizzle"),
    });
    for (const id of ["user-a", "user-b"]) {
      database.db
        .insert(users)
        .values({
          id,
          email: `${id}@example.com`,
          passwordHash: "test",
          displayName: id,
          timezone: "Asia/Shanghai",
          createdAt: seededAt,
          updatedAt: seededAt,
        })
        .run();
    }
    database.db
      .insert(categories)
      .values({
        id: "food-a",
        userId: "user-a",
        name: "Food",
        kind: "expense",
        isSystem: false,
        sortOrder: 0,
        createdAt: seededAt,
        updatedAt: seededAt,
      })
      .run();
    database.db
      .insert(storedFiles)
      .values([
        {
          id: "file-a",
          userId: "user-a",
          kind: "bill",
          originalName: "bill.csv",
          storageKey: "user-a/bill.csv",
          mimeType: "text/csv",
          extension: "csv",
          size: 100,
          sha256: "file-hash",
          createdAt: seededAt,
        },
        {
          id: "screenshot-a",
          userId: "user-a",
          kind: "screenshot",
          originalName: "receipt.png",
          storageKey: "user-a/receipt.png",
          mimeType: "image/png",
          extension: "png",
          size: 100,
          sha256: "image-hash",
          createdAt: seededAt,
        },
      ])
      .run();
    ledger = createLedgerTransactionService(database.db);
  });

  afterEach(() => database.sqlite.close());

  describe("file import", () => {
    const missing = "导入来源不存在、已失效或属于其他用户";
    const stale = "导入记录的账本字段已过期";
    const changed = "导入记录在最终确认前已变化";

    const item: Item = {
      sourceItemRef: "import-item-a",
      decision: "post",
      candidate: {
        facts,
        provenance: {
          kind: "file_import",
          importItemId: "import-item-a",
          batchId: "batch-a",
          fileId: "file-a",
          platform: "alipay",
          platformTransactionId: "ALI-1",
          platformStatus: "Transaction successful",
        },
      },
    };

    function seed(
      options: {
        batchStatus?: "reviewing" | "completed";
        decision?: "import" | "skip" | "import_anyway";
        normalizedData?: Record<string, unknown> | null;
      } = {},
    ) {
      database.db
        .insert(importBatches)
        .values(
          ["batch-a", "batch-b"].map((id) => ({
            id,
            userId: "user-a",
            fileId: "file-a",
            source: "alipay" as const,
            status: options.batchStatus ?? ("reviewing" as const),
            createdAt: seededAt,
            updatedAt: seededAt,
          })),
        )
        .run();
      database.db
        .insert(importItems)
        .values({
          id: "import-item-a",
          userId: "user-a",
          batchId: "batch-a",
          rowNumber: 1,
          rawData: { amount: "35.80" },
          normalizedData:
            options.normalizedData === undefined
              ? {
                  ...facts,
                  source: "alipay",
                  platformTransactionId: "ALI-1",
                  status: "Transaction successful",
                }
              : options.normalizedData,
          validationErrors: [],
          warnings: [],
          decision: options.decision ?? "import",
          createdAt: seededAt,
          updatedAt: seededAt,
        })
        .run();
    }

    it("posts the reviewed import item with its file, batch and platform identity", () => {
      seed();

      const { transaction, revision, audit } = postedRows(
        confirm("user-a", item),
      );

      expect(transaction).toMatchObject({
        ...facts,
        source: "alipay",
        platformTransactionId: "ALI-1",
        status: "Transaction successful",
        originalFileId: "file-a",
        importBatchId: "batch-a",
        recognitionConfidence: null,
      });
      expect(revision?.provenanceSnapshot).toEqual(item.candidate.provenance);
      expect(audit).toMatchObject({
        sourceKind: "file_import",
        sourceItemRef: "import-item-a",
      });
    });

    it("posts an item the user chose to import despite a possible duplicate", () => {
      seed({ decision: "import_anyway" });

      expect(confirm("user-a", item)).toMatchObject({
        status: "completed",
        items: [{ outcome: "posted" }],
      });
    });

    it("skips an item the user chose to skip", () => {
      seed({ decision: "skip" });

      expect(
        confirm("user-a", withChange(item, { decision: "skip" })),
      ).toMatchObject({ status: "completed", items: [{ outcome: "skipped" }] });
      nothingPosted();
    });

    it("expects no platform identity when the statement row has none", () => {
      seed({ normalizedData: { ...facts, platformTransactionId: 42, status: 7 } });
      const withoutIdentity = withChange(item, {
        provenance: { platformTransactionId: null, platformStatus: null },
      });

      expect(rejectionOf("user-a", item)).toMatchObject({ message: changed });
      const { transaction } = postedRows(confirm("user-a", withoutIdentity));
      expect(transaction).toMatchObject({
        platformTransactionId: null,
        status: null,
      });
    });

    it.each<[string, ItemChange, string]>([
      ["names another item as its source", { sourceItemRef: "import-item-b" }, missing],
      ["names an import item that does not exist", { provenance: { importItemId: "import-item-b" } }, missing],
      ["names a batch that does not hold the item", { provenance: { batchId: "batch-b" } }, missing],
      ["names a batch that does not exist", { provenance: { batchId: "batch-c" } }, missing],
      ["names another file than the batch's", { provenance: { fileId: "file-b" } }, missing],
      ["names another platform than the batch's", { provenance: { platform: "wechat" } }, missing],
      ["changed an amount", { facts: { amountMinor: 3590 } }, changed],
      ["changed the platform transaction id", { provenance: { platformTransactionId: "ALI-2" } }, changed],
      ["changed the platform status", { provenance: { platformStatus: "Refunded" } }, changed],
      ["skips an item the user chose to import", { decision: "skip" }, changed],
    ])("rejects a candidate that %s", (_, change, message) => {
      seed();

      expect(rejectionOf("user-a", withChange(item, change))).toEqual({
        code: "INVALID_SOURCE_REFERENCE",
        status: 409,
        message,
      });
      nothingPosted();
    });

    it("rejects posting an item the user chose to skip", () => {
      seed({ decision: "skip" });

      expect(rejectionOf("user-a", item)).toMatchObject({ message: changed });
    });

    it("rejects an item whose batch is no longer in review", () => {
      seed({ batchStatus: "completed" });

      expect(rejectionOf("user-a", item)).toMatchObject({
        code: "INVALID_SOURCE_REFERENCE",
        message: missing,
      });
    });

    it("rejects another user's import item", () => {
      seed();

      expect(rejectionOf("user-b", item)).toMatchObject({
        code: "INVALID_SOURCE_REFERENCE",
        message: missing,
      });
      nothingPosted();
    });

    it.each<[string, Record<string, unknown> | null]>([
      ["no canonical ledger fields", null],
      ["canonical ledger fields that no longer validate", { ...facts, amountMinor: -1 }],
    ])("rejects an item with %s as stale", (_, normalizedData) => {
      seed({ normalizedData });

      expect(rejectionOf("user-a", item)).toEqual({
        code: "INVALID_SOURCE_REFERENCE",
        status: 409,
        message: stale,
      });
    });
  });

  describe("screenshot recognition", () => {
    const missing = "截图来源不存在、已失效或属于其他用户";
    const stale = "截图记录的账本字段已过期";
    const changed = "截图记录在最终确认前已变化";

    const item: Item = {
      sourceItemRef: "recognition-item-a",
      decision: "post",
      candidate: {
        facts,
        provenance: {
          kind: "screenshot_recognition",
          recognitionItemId: "recognition-item-a",
          jobId: "job-a",
          fileId: "screenshot-a",
          providerId: "vision-provider",
          platformTransactionId: "SHOT-1",
          platformStatus: "Payment successful",
          confidenceBasisPoints: 8765,
        },
      },
    };

    function seed(
      options: {
        jobStatus?: "reviewing" | "completed";
        itemStatus?: "recognized" | "recognition_failed";
        decision?: "import" | "skip";
        normalizedData?: Record<string, unknown> | null;
      } = {},
    ) {
      database.db
        .insert(recognitionJobs)
        .values(
          ["job-a", "job-b"].map((id) => ({
            id,
            userId: "user-a",
            status: options.jobStatus ?? ("reviewing" as const),
            providerId: "vision-provider",
            totalCount: 1,
            succeededCount: 1,
            createdAt: seededAt,
            updatedAt: seededAt,
          })),
        )
        .run();
      database.db
        .insert(recognitionItems)
        .values({
          id: "recognition-item-a",
          userId: "user-a",
          jobId: "job-a",
          fileId: "screenshot-a",
          position: 1,
          status: options.itemStatus ?? "recognized",
          normalizedData:
            options.normalizedData === undefined
              ? {
                  ...facts,
                  source: "screenshot",
                  platformTransactionId: "SHOT-1",
                  transactionStatus: "Payment successful",
                  confidence: 0.8765,
                }
              : options.normalizedData,
          validationErrors: [],
          warnings: [],
          decision: options.decision ?? "import",
          createdAt: seededAt,
          updatedAt: seededAt,
        })
        .run();
    }

    it("posts the recognized screenshot with its file and confidence in basis points", () => {
      seed();

      const { transaction, revision, audit } = postedRows(
        confirm("user-a", item),
      );

      expect(transaction).toMatchObject({
        ...facts,
        source: "screenshot",
        platformTransactionId: "SHOT-1",
        status: "Payment successful",
        originalFileId: "screenshot-a",
        importBatchId: null,
        recognitionConfidence: 8765,
      });
      expect(revision?.provenanceSnapshot).toEqual(item.candidate.provenance);
      expect(audit).toMatchObject({ sourceKind: "screenshot_recognition" });
    });

    it("expects no confidence or platform identity when recognition gave none", () => {
      seed({ normalizedData: { ...facts, confidence: "high" } });
      const withoutIdentity = withChange(item, {
        provenance: {
          platformTransactionId: null,
          platformStatus: null,
          confidenceBasisPoints: null,
        },
      });

      expect(rejectionOf("user-a", item)).toMatchObject({ message: changed });
      const { transaction } = postedRows(confirm("user-a", withoutIdentity));
      expect(transaction).toMatchObject({
        platformTransactionId: null,
        status: null,
        recognitionConfidence: null,
      });
    });

    it("skips a screenshot the user chose to skip", () => {
      seed({ decision: "skip" });

      expect(rejectionOf("user-a", item)).toMatchObject({ message: changed });
      expect(
        confirm("user-a", withChange(item, { decision: "skip" })),
      ).toMatchObject({ status: "completed", items: [{ outcome: "skipped" }] });
    });

    it.each<[string, ItemChange, string]>([
      ["names another item as its source", { sourceItemRef: "recognition-item-b" }, missing],
      ["names a recognition item that does not exist", { provenance: { recognitionItemId: "recognition-item-b" } }, missing],
      ["names a job that does not hold the item", { provenance: { jobId: "job-b" } }, missing],
      ["names a job that does not exist", { provenance: { jobId: "job-c" } }, missing],
      ["names another screenshot than the item's", { provenance: { fileId: "screenshot-b" } }, missing],
      ["names another recognition provider", { provenance: { providerId: "other-provider" } }, missing],
      ["changed the merchant", { facts: { merchantName: "Hill Cafe" } }, changed],
      ["changed the recognition confidence", { provenance: { confidenceBasisPoints: 8766 } }, changed],
      ["changed the platform transaction id", { provenance: { platformTransactionId: "SHOT-2" } }, changed],
      ["changed the platform status", { provenance: { platformStatus: "Pending" } }, changed],
      ["skips a screenshot the user chose to import", { decision: "skip" }, changed],
    ])("rejects a candidate that %s", (_, change, message) => {
      seed();

      expect(rejectionOf("user-a", withChange(item, change))).toEqual({
        code: "INVALID_SOURCE_REFERENCE",
        status: 409,
        message,
      });
      nothingPosted();
    });

    it.each<[string, Parameters<typeof seed>[0]]>([
      ["its job is no longer in review", { jobStatus: "completed" }],
      ["recognition failed", { itemStatus: "recognition_failed" }],
    ])("rejects a screenshot when %s", (_, options) => {
      seed(options);

      expect(rejectionOf("user-a", item)).toMatchObject({
        code: "INVALID_SOURCE_REFERENCE",
        message: missing,
      });
    });

    it("rejects another user's screenshot", () => {
      seed();

      expect(rejectionOf("user-b", item)).toMatchObject({ message: missing });
    });

    it.each<[string, Record<string, unknown> | null]>([
      ["no canonical ledger fields", null],
      ["canonical ledger fields that no longer validate", { ...facts, currency: "JPY" }],
    ])("rejects a screenshot with %s as stale", (_, normalizedData) => {
      seed({ normalizedData });

      expect(rejectionOf("user-a", item)).toEqual({
        code: "INVALID_SOURCE_REFERENCE",
        status: 409,
        message: stale,
      });
    });
  });

  describe("notification and payment page captures", () => {
    const missing = "通知候选不存在、已失效或属于其他用户";
    const stale = "通知候选的账本字段已过期";
    const changed = "通知候选在最终确认前已变化";

    const item: Item = {
      sourceItemRef: "capture-a",
      decision: "post",
      candidate: {
        facts,
        provenance: {
          kind: "notification_capture",
          captureId: "capture-a",
          platform: "alipay",
          sourcePackage: "com.eg.android.AlipayGphone",
          parserId: "alipay-payment-success",
          parserVersion: 1,
          evidenceDigest: "b".repeat(64),
          platformTransactionId: null,
          platformStatus: "success",
          confidenceBasisPoints: 9500,
        },
      },
    };

    const pageItem = withChange(item, {
      provenance: {
        kind: "payment_page_capture",
        platform: "wechat",
        sourcePackage: "com.tencent.mm",
        parserId: "wechat_payment_page_v1",
      },
    });

    function seed(
      options: {
        status?: "reviewing" | "completed";
        decision?: "import" | "skip";
        normalizedData?: Record<string, unknown>;
        platform?: "alipay" | "wechat";
        sourcePackage?: string;
        parserId?: string;
      } = {},
    ) {
      database.db
        .insert(notificationCaptures)
        .values({
          id: "capture-a",
          userId: "user-a",
          idempotencyKey: "a".repeat(64),
          platform: options.platform ?? "alipay",
          sourcePackage: options.sourcePackage ?? "com.eg.android.AlipayGphone",
          notificationPostedAt: facts.transactionTime,
          parserId: options.parserId ?? "alipay-payment-success",
          parserVersion: 1,
          evidenceDigest: "b".repeat(64),
          confidenceBasisPoints: 9500,
          normalizedData: options.normalizedData ?? facts,
          validationErrors: [],
          warnings: [],
          decision: options.decision ?? "import",
          status: options.status ?? "reviewing",
          createdAt: seededAt,
          updatedAt: seededAt,
        })
        .run();
    }

    it("posts a notification candidate under its platform with parser confidence", () => {
      seed();

      const { transaction, revision, audit } = postedRows(
        confirm("user-a", item),
      );

      expect(transaction).toMatchObject({
        ...facts,
        source: "alipay",
        platformTransactionId: null,
        status: "success",
        originalFileId: null,
        importBatchId: null,
        recognitionConfidence: 9500,
      });
      expect(revision?.provenanceSnapshot).toEqual(item.candidate.provenance);
      expect(audit).toMatchObject({ sourceKind: "notification_capture" });
    });

    it("posts a payment page candidate with payment page provenance", () => {
      seed({
        platform: "wechat",
        sourcePackage: "com.tencent.mm",
        parserId: "wechat_payment_page_v1",
      });

      const { transaction, revision, audit } = postedRows(
        confirm("user-a", pageItem),
      );

      expect(transaction).toMatchObject({
        source: "wechat",
        status: "success",
        recognitionConfidence: 9500,
      });
      expect(revision?.provenanceSnapshot).toEqual(
        pageItem.candidate.provenance,
      );
      expect(audit).toMatchObject({ sourceKind: "payment_page_capture" });
    });

    it("rejects a payment page candidate relabelled as a notification", () => {
      seed({
        platform: "wechat",
        sourcePackage: "com.tencent.mm",
        parserId: "wechat_payment_page_v1",
      });

      expect(
        rejectionOf(
          "user-a",
          withChange(pageItem, { provenance: { kind: "notification_capture" } }),
        ),
      ).toMatchObject({ code: "INVALID_SOURCE_REFERENCE", message: changed });
    });

    it("skips a candidate the user chose to skip", () => {
      seed({ decision: "skip" });

      expect(rejectionOf("user-a", item)).toMatchObject({ message: changed });
      expect(
        confirm("user-a", withChange(item, { decision: "skip" })),
      ).toMatchObject({ status: "completed", items: [{ outcome: "skipped" }] });
    });

    it.each<[string, ItemChange, string]>([
      ["names another item as its source", { sourceItemRef: "capture-b" }, missing],
      ["names a capture that does not exist", { provenance: { captureId: "capture-b" } }, missing],
      ["changed the transaction time", { facts: { transactionTime: "2026-07-16T04:31:00.000Z" } }, changed],
      ["names another platform", { provenance: { platform: "wechat" } }, changed],
      ["names another source package", { provenance: { sourcePackage: "com.example.pay" } }, changed],
      ["names another parser", { provenance: { parserId: "alipay-payment-success-v2" } }, changed],
      ["names another parser version", { provenance: { parserVersion: 2 } }, changed],
      ["carries other evidence", { provenance: { evidenceDigest: "c".repeat(64) } }, changed],
      ["changed the parser confidence", { provenance: { confidenceBasisPoints: 9400 } }, changed],
      ["skips a candidate the user chose to post", { decision: "skip" }, changed],
    ])("rejects a candidate that %s", (_, change, message) => {
      seed();

      expect(rejectionOf("user-a", withChange(item, change))).toEqual({
        code: "INVALID_SOURCE_REFERENCE",
        status: 409,
        message,
      });
      nothingPosted();
    });

    it("rejects a candidate that is no longer in review", () => {
      seed({ status: "completed" });

      expect(rejectionOf("user-a", item)).toMatchObject({ message: missing });
    });

    it("rejects another user's candidate", () => {
      seed();

      expect(rejectionOf("user-b", item)).toMatchObject({ message: missing });
    });

    it("rejects a candidate whose stored fields no longer validate as stale", () => {
      seed({ normalizedData: { ...facts, amountMinor: 35.8 } });

      expect(rejectionOf("user-a", item)).toEqual({
        code: "INVALID_SOURCE_REFERENCE",
        status: 409,
        message: stale,
      });
    });
  });
});
