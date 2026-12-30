import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { transactionRevisions, transactions } from "@/db/schema";
import { createLocalFileStorage } from "@/services/file-storage-service";
import { createImportService } from "@/services/import-service";
import { useTemporaryStorage } from "@/services/import-service/test-support";
import { createLedgerTransactionService } from "@/services/ledger-transaction";
import { createNotificationCaptureService } from "@/services/notification-capture-service";
import { stubRuntime } from "@/services/notification-capture-service/test-support";
import { createTestDatabase, insertCategory, insertUser, type TestDatabase } from "@/test/database";

const userId = "wechat-user";

describe("a WeChat payment seen by the phone and in the statement", () => {
  let database: TestDatabase;
  let removeStorage: () => Promise<void>;
  let imports: ReturnType<typeof createImportService>;
  let captures: ReturnType<typeof createNotificationCaptureService>;

  beforeEach(async () => {
    database = createTestDatabase();
    insertUser(database.db, { id: userId });
    insertCategory(database.db, { id: "other", userId, name: "Other", kind: "both", isSystem: true });
    removeStorage = await useTemporaryStorage();
    imports = createImportService(database.db, createLocalFileStorage(database.db));
    captures = createNotificationCaptureService(database.db, stubRuntime({ enabled: false }));
  });

  afterEach(async () => {
    database.sqlite.close();
    await removeStorage();
  });

  async function capture(key: string, postedAt: string) {
    const { items } = await captures.ingest(userId, { events: [{
      idempotencyKey: key.repeat(64), platform: "wechat", sourcePackage: "com.tencent.mm", postedAt,
      parserId: "wechat_payment_page_ocr_v1", parserVersion: 1, evidenceDigest: key.repeat(64),
      confidenceBasisPoints: 8_500, facts: { amountMinor: 1880, merchantName: "山岚咖啡" },
    }] });
    const item = items[0]!;
    if (!("captureId" in item)) throw new Error("capture refused");
    return item;
  }

  async function upload(...times: string[]) {
    const csv = [
      "微信支付账单明细",
      "交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号",
      ...times.map((time, index) => `${time},商户消费,山岚餐饮有限公司,早餐,支出,¥18.80,零钱,支付成功,WX-${index}`),
    ].join("\n");
    const { batchId } = await imports.upload(userId, new File([csv], "wechat.csv", { type: "text/csv" }));
    return { batchId, items: imports.getReview(userId, batchId).items };
  }

  const posted = () => database.db.select().from(transactions).all();

  it("asks before importing the row of a captured payment and lets it be skipped", async () => {
    captures.updateSettings(userId, { autoPostPaymentPages: true });
    expect(await capture("a", "2026-07-27T04:30:01.400Z")).toMatchObject({ reviewStatus: "completed" });
    const { batchId, items } = await upload("2026-07-27 12:30:00");
    expect(items).toMatchObject([{ duplicateStatus: "possible_duplicate", decision: "pending" }]);
    expect(() => imports.confirm(userId, batchId)).toThrow();
    expect(posted()).toHaveLength(1);
    imports.setItemDecision(userId, batchId, items[0]!.id, "skip");
    imports.confirm(userId, batchId);
    expect(posted()).toHaveLength(1);
  });

  it("keeps two real payments of one amount when the user says so, and an edit asks again", async () => {
    captures.updateSettings(userId, { autoPostPaymentPages: true });
    await capture("a", "2026-07-27T04:30:01.400Z");
    const { batchId, items } = await upload("2026-07-27 12:33:00");
    imports.setItemDecision(userId, batchId, items[0]!.id, "import_anyway");
    imports.confirm(userId, batchId);
    expect(posted()).toHaveLength(2);

    const row = posted().find((item) => item.platformTransactionId)!;
    const facts = database.db.select().from(transactionRevisions).all()
      .find((item) => item.transactionId === row.id)!.factsSnapshot;
    const command = {
      transactionId: row.id, expectedRevisionId: row.currentRevisionId!, operationId: "note",
      facts: { ...facts, description: "Second cup" }, learnCategoryRule: false,
    };
    const ledger = createLedgerTransactionService(database.db);
    const review = ledger.amendTransaction(userId, command);
    if (review.status !== "needs_review") throw new Error(review.status);
    expect(review.assessment.reasonCode).toBe("capture_statement_near_time");
    expect(ledger.amendTransaction(userId, {
      ...command, duplicateOverride: { assessmentDigest: review.assessmentDigest },
    }).status).toBe("completed");
  });

  it("holds an automatic capture that arrives after its statement row", async () => {
    const { batchId } = await upload("2026-07-27 12:30:00");
    imports.confirm(userId, batchId);
    captures.updateSettings(userId, { autoPostPaymentPages: true });
    const item = await capture("a", "2026-07-27T04:30:40.000Z");
    expect(item.reviewStatus).toBe("reviewing");
    expect(captures.list(userId, {}).items).toMatchObject([{ duplicateStatus: "possible_duplicate" }]);
    expect(posted()).toHaveLength(1);
  });
});
