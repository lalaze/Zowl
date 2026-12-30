import { createRecurringExpenseService } from "@/services/recurring-expense-service";
import { createHash } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  importBatches,
  importItems,
  merchantCategoryRules,
  notificationCaptures,
  postingConfirmations,
  transactionRevisions,
  transactionSupplementalEvidence,
  transactions,
} from "@/db/schema";
import { createTransactionFingerprint } from "@/lib/fingerprint";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import type { ImportItemEditInput } from "@/services/import-service/cleaner";
import { createLocalFileStorage } from "@/services/file-storage-service";
import { createImportService } from "@/services/import-service";
import { createLedgerTransactionService } from "@/services/ledger-transaction";
import { createNotificationCaptureService } from "@/services/notification-capture-service";
import {
  refusal,
  stageRows,
  useTemporaryStorage,
} from "@/services/import-service/test-support";
import { createTestDatabase, insertCategory, insertUser, type TestDatabase } from "@/test/database";

const userId = "enrich-user";
const otherUserId = "other-enrich-user";

type FieldOrigin = (typeof notificationCaptures.$inferInsert)["fieldOrigins"];

function cafeRow(id: string, overrides: { time?: string; amount?: string; type?: string; status?: string; payment?: string } = {}) {
  return [
    id,
    overrides.time ?? "2026-07-15 12:30:00",
    "Mountain Cafe",
    "Latte coffee",
    overrides.amount ?? "35.80",
    overrides.type ?? "Expense",
    overrides.status ?? "Transaction successful",
    overrides.payment ?? "Alipay balance",
  ].join(",");
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

describe("Alipay bill enrichment", () => {
  let database: TestDatabase;
  let removeStorage: () => Promise<void>;
  let service: ReturnType<typeof createImportService>;
  let captureService: ReturnType<typeof createNotificationCaptureService>;

  beforeEach(async () => {
    database = createTestDatabase();
    for (const id of [userId, otherUserId]) insertUser(database.db, { id });
    insertCategory(database.db, { id: "food", userId, name: "Food", kind: "expense", isSystem: true });
    insertCategory(database.db, { id: "other", userId, name: "Other", kind: "both", isSystem: true, sortOrder: 1 });
    removeStorage = await useTemporaryStorage();
    service = createImportService(
      database.db,
      createLocalFileStorage(database.db),
    );
    captureService = createNotificationCaptureService(database.db);
  });

  const stage = (rows: string[]) => stageRows(service, userId, rows);

  afterEach(async () => {
    database.sqlite.close();
    await removeStorage();
  });

  function insertCapture(
    id: string,
    options: {
      owner?: string;
      platform?: "alipay" | "wechat";
      postedAt?: string;
      facts?: Record<string, unknown>;
      fieldOrigins?: FieldOrigin;
      status?: "reviewing" | "completed";
      resultTransactionId?: string | null;
    } = {},
  ) {
    const postedAt = options.postedAt ?? "2026-07-15T04:30:00.000Z";
    database.db
      .insert(notificationCaptures)
      .values({
        id,
        userId: options.owner ?? userId,
        idempotencyKey: digest(id),
        platform: options.platform ?? "alipay",
        sourcePackage: "com.eg.android.AlipayGphone",
        notificationPostedAt: postedAt,
        parserId: "alipay-payment-success",
        parserVersion: 1,
        evidenceDigest: digest(`evidence-${id}`),
        confidenceBasisPoints: 9_000,
        normalizedData: {
          type: "expense",
          amountMinor: 3_580,
          currency: "CNY",
          merchantName: null,
          description: "Alipay payment notification",
          categoryId: null,
          transactionTime: postedAt,
          paymentMethod: "Alipay",
          ...options.facts,
        },
        fieldOrigins:
          options.fieldOrigins === undefined
            ? {
                merchantName: "parser",
                description: "system_default",
                paymentMethod: "system_default",
                categoryId: "categorization_rule",
              }
            : options.fieldOrigins,
        validationErrors: [],
        warnings: [],
        status: options.status ?? "reviewing",
        resultTransactionId: options.resultTransactionId ?? null,
        createdAt: postedAt,
        updatedAt: postedAt,
      })
      .run();
  }

  async function ingestCapture(key: string, postedAt = "2026-07-15T04:30:00.000Z") {
    const result = await captureService.ingest(userId, {
      events: [
        {
          idempotencyKey: digest(key),
          platform: "alipay",
          sourcePackage: "com.eg.android.AlipayGphone",
          postedAt,
          parserId: "alipay_payment_page_v1",
          parserVersion: 1,
          evidenceDigest: digest(`evidence-${key}`),
          confidenceBasisPoints: 9_000,
          facts: { amountMinor: 3_580, merchantName: null },
        },
      ],
    });
    return (result.items[0] as { captureId: string }).captureId;
  }

  function postedCaptureTransaction(captureId: string) {
    insertCapture(captureId);
    const posted = captureService.confirm(userId, captureId, { decision: "post" });
    if (posted.status !== "completed" || !posted.outcome?.transactionId) {
      throw new Error("expected the capture to post");
    }
    const transactionId = posted.outcome.transactionId;
    const transaction = database.db
      .select()
      .from(transactions)
      .where(eq(transactions.id, transactionId))
      .get()!;
    return { captureId, transactionId, transaction };
  }

  function amend(
    transactionId: string,
    facts: Partial<{
      type: "expense" | "income";
      amountMinor: number;
      currency: string;
      merchantName: string | null;
      description: string | null;
      categoryId: string | null;
    }>,
  ) {
    const current = database.db
      .select()
      .from(transactions)
      .where(eq(transactions.id, transactionId))
      .get()!;
    const outcome = createLedgerTransactionService(database.db).amendTransaction(userId, {
      transactionId,
      expectedRevisionId: current.currentRevisionId!,
      operationId: `test-amend-${transactionId}-${current.revisionNumber}`,
      facts: {
        type: current.type,
        amountMinor: current.amountMinor,
        currency: current.currency,
        merchantName: current.merchantName,
        description: current.description,
        categoryId: current.categoryId,
        transactionTime: current.transactionTime,
        paymentMethod: current.paymentMethod,
        ...facts,
      },
      learnCategoryRule: false,
    });
    expect(outcome.status).toBe("completed");
  }

  function confirmError(batchId: string) {
    return refusal(() => service.confirm(userId, batchId));
  }

  function confirmationVersion(batchId: string) {
    return database.db
      .select({ version: importBatches.confirmationVersion })
      .from(importBatches)
      .where(eq(importBatches.id, batchId))
      .get()!.version;
  }

  function evidenceRows() {
    return database.db.select().from(transactionSupplementalEvidence).all();
  }

  describe("matching", () => {
    it("proposes statement values for a pending capture and records the immutable facts", async () => {
      insertCapture("capture-ready");

      const { items } = await stage([cafeRow("ALI-READY")]);

      expect(items[0]).toMatchObject({
        decision: "import",
        duplicateStatus: "unique",
        duplicateTransactionId: null,
        warnings: [],
      });
      expect(items[0]!.enrichmentData).toEqual({
        status: "ready",
        targetKind: "notification_capture",
        targetId: "capture-ready",
        captureId: "capture-ready",
        targetVersion: "1",
        immutable: {
          amountMinor: 3_580,
          currency: "CNY",
          transactionTime: "2026-07-15T04:30:00.000Z",
        },
        current: {
          merchantName: null,
          description: "Alipay payment notification",
          paymentMethod: "Alipay",
          categoryId: null,
        },
        proposed: {
          merchantName: "Mountain Cafe",
          description: "Latte coffee",
          paymentMethod: "Alipay balance",
          categoryId: "food",
        },
        conflicts: [],
        resolutions: {
          merchantName: "use_bill",
          description: "use_bill",
          paymentMethod: "use_bill",
          categoryId: "use_bill",
        },
      });
    });

    it("only considers Alipay expense rows against the same user's Alipay captures", async () => {
      insertCapture("capture-wechat", { platform: "wechat" });
      insertCapture("capture-foreign", { owner: otherUserId });

      const { items } = await stage([cafeRow("ALI-NO-TARGET")]);
      expect(items[0]!.enrichmentData).toBeNull();

      insertCapture("capture-mine");
      const income = await stage([cafeRow("ALI-INCOME", { type: "Income" })]);
      expect(income.items[0]!.enrichmentData).toBeNull();

      const wechat = await service.upload(
        userId,
        new File(
          [
            [
              "WeChat Pay statement details",
              "Transaction time,Transaction type,Counterparty,Item,Income/Expense,Amount(CNY),Payment method,Current status,Transaction number,Notes",
              "2026-07-15 12:30:00,Merchant purchase,Mountain Cafe,Latte coffee,Expense,¥35.80,WeChat balance,Payment successful,WX-ENRICH,",
            ].join("\n"),
          ],
          "wechat.csv",
          { type: "text/csv" },
        ),
      );
      expect(wechat.source).toBe("wechat");
      expect(
        service.getReview(userId, wechat.batchId).items[0]!.enrichmentData,
      ).toBeNull();

      const alipay = await stage([cafeRow("ALI-MINE")]);
      expect(alipay.items[0]!.enrichmentData).toMatchObject({
        targetId: "capture-mine",
      });
    });

    it("requires the capture's own amount, currency, type and time to match", async () => {
      insertCapture("capture-amount", { facts: { amountMinor: 3_581 } });
      insertCapture("capture-currency", { facts: { currency: "USD" } });
      insertCapture("capture-income", { facts: { type: "income" } });
      insertCapture("capture-time", {
        facts: { transactionTime: "2026-07-15T04:35:01.000Z" },
      });
      insertCapture("capture-corrupt", { facts: { amountMinor: "35.80" } });

      const { items } = await stage([cafeRow("ALI-NONE")]);

      expect(items[0]!.enrichmentData).toBeNull();
    });

    it("matches captures up to five minutes before or after the statement time", async () => {
      insertCapture("capture-before", { postedAt: "2026-07-15T04:25:00.000Z" });
      insertCapture("capture-after", {
        postedAt: "2026-07-15T05:05:00.000Z",
        facts: { amountMinor: 1_200 },
      });
      insertCapture("capture-too-late", {
        postedAt: "2026-07-15T06:05:01.000Z",
        facts: { amountMinor: 2_200 },
      });

      const { items } = await stage([
        cafeRow("ALI-BEFORE"),
        cafeRow("ALI-AFTER", { time: "2026-07-15 13:00:00", amount: "12.00" }),
        cafeRow("ALI-LATE", { time: "2026-07-15 14:00:00", amount: "22.00" }),
      ]);

      expect(items.map((item) => item.enrichmentData?.targetId ?? null)).toEqual([
        "capture-before",
        "capture-after",
        null,
      ]);
    });

    it("never proposes a target whose statement row is already linked as evidence", async () => {
      const { transactionId } = postedCaptureTransaction("evidence-linked");
      const first = await stage([cafeRow("ALI-LINKED")]);
      service.confirm(userId, first.batchId);
      expect(evidenceRows()).toEqual([
        expect.objectContaining({ transactionId, platformTransactionId: "ALI-LINKED" }),
      ]);

      const { items } = await stage([
        cafeRow("ALI-LINKED"),
        cafeRow("ALI-FRESH"),
      ]);

      expect(items[0]).toMatchObject({
        enrichmentData: null,
        duplicateStatus: "duplicate",
        duplicateTransactionId: transactionId,
        decision: "skip",
      });
      expect(items[1]!.enrichmentData).toBeNull();
    });

    it("still recognizes a transaction whose earlier statement had a shortened ID", async () => {
      const { transactionId } = postedCaptureTransaction("enriched-shortened");
      service.confirm(userId, (await stage([cafeRow("ALI-FIRST")])).batchId);
      database.db
        .update(transactionSupplementalEvidence)
        .set({ platformTransactionId: "2.02607E+27" })
        .run();
      amend(transactionId, { merchantName: "My Cafe" });

      const { items } = await stage([cafeRow("ALI-FIRST")]);
      expect(items[0]!.enrichmentData).toMatchObject({ targetId: transactionId });
    });

    // A spreadsheet that shortens the IDs also drops the seconds, so another time proves nothing.
    it.each([
      ["2.02607E+27", "ALI-FIRST", "2026-07-15 12:30:45"],
      ["2.02607E+27", "ALI-SECOND", "2026-07-15 12:33:00"],
      [null, "ALI-SECOND", "2026-07-15 12:33:00"],
      ["ALI-FIRST", "2.02607E+27", "2026-07-15 12:33:00"],
    ])("asks when the IDs %s and %s cannot tell whether a row is the payment completed before", async (earlier, id, time) => {
      const { transactionId } = postedCaptureTransaction("enriched-unclear");
      service.confirm(userId, (await stage([cafeRow("ALI-FIRST")])).batchId);
      database.db.update(transactionSupplementalEvidence).set({ platformTransactionId: earlier }).run();
      amend(transactionId, { merchantName: "My Cafe" });

      const { batchId, items } = await stage([cafeRow(id, { time })]);
      expect(items[0]).toMatchObject({
        decision: "pending",
        enrichmentData: { status: "ambiguous", candidateTargetIds: [transactionId] },
      });
      service.setItemDecision(userId, batchId, items[0]!.id, "import_anyway");
      service.confirm(userId, batchId);
      expect(database.db.select().from(transactions).all()).toHaveLength(2);
    });

    it("asks when a late capture of the same payment is waiting too", async () => {
      const { transactionId } = postedCaptureTransaction("enriched-early");
      service.confirm(userId, (await stage([cafeRow("ALI-FIRST")])).batchId);
      database.db.update(transactionSupplementalEvidence).set({ platformTransactionId: null }).run();
      amend(transactionId, { merchantName: "My Cafe" });
      insertCapture("captured-late", { postedAt: "2026-07-15T04:30:10.000Z" });

      const { items } = await stage([cafeRow("ALI-FIRST", { time: "2026-07-15 12:30:45" })]);
      expect(items[0]).toMatchObject({ decision: "pending", enrichmentData: { status: "ambiguous" } });
    });

    it("asks when a file with shortened IDs is imported again after a merchant was renamed", async () => {
      const row = cafeRow("2.02607E+27");
      service.confirm(userId, (await stage([row])).batchId);
      const [posted] = database.db.select().from(transactions).all();
      amend(posted!.id, { merchantName: "My Cafe" });

      const { batchId, items } = await stage([row]);
      expect(items[0]).toMatchObject({
        decision: "pending",
        duplicateStatus: "possible_duplicate",
        duplicateTransactionId: posted!.id,
      });
      expect(confirmError(batchId)).toMatchObject({ code: "UNRESOLVED_DUPLICATES" });
      service.setItemDecision(userId, batchId, items[0]!.id, "import_anyway");
      service.confirm(userId, batchId);
      expect(database.db.select().from(transactions).all()).toHaveLength(2);
    });

    it("posts a capture at the exact time of a statement payment of another merchant", async () => {
      service.confirm(userId, (await stage([cafeRow("ALI-OTHER")])).batchId);
      insertCapture("capture-same-moment", { facts: { merchantName: "Harbor Bakery" } });

      expect(captureService.confirm(userId, "capture-same-moment", { decision: "post" })).toMatchObject({
        status: "completed",
      });
      expect(database.db.select().from(transactions).all()).toHaveLength(2);
    });

    it("posts a payment that a later statement lists next to an enriched one", async () => {
      const { transactionId } = postedCaptureTransaction("enriched-earlier");
      service.confirm(userId, (await stage([cafeRow("ALI-FIRST")])).batchId);

      const second = await stage([
        cafeRow("ALI-FIRST"),
        cafeRow("ALI-SECOND", { time: "2026-07-15 12:33:00" }),
      ]);
      expect(second.items[1]).toMatchObject({
        duplicateStatus: "possible_duplicate",
        duplicateTransactionId: transactionId,
        decision: "pending",
      });
      service.setItemDecision(userId, second.batchId, second.items[1]!.id, "import_anyway");
      service.confirm(userId, second.batchId);

      expect(
        database.db.select({ id: transactions.platformTransactionId }).from(transactions).all(),
      ).toEqual([{ id: null }, { id: "ALI-SECOND" }]);
    });

    it("follows a posted capture to its active transaction and its current revision", async () => {
      const { captureId, transactionId, transaction } =
        postedCaptureTransaction("posted-target");

      const { items } = await stage([cafeRow("ALI-POSTED")]);

      expect(items[0]).toMatchObject({
        duplicateStatus: "unique",
        duplicateTransactionId: null,
        warnings: [],
      });
      expect(items[0]!.enrichmentData).toMatchObject({
        status: "ready",
        targetKind: "transaction",
        targetId: transactionId,
        captureId,
        targetVersion: transaction.currentRevisionId,
        immutable: {
          amountMinor: 3_580,
          currency: "CNY",
          transactionTime: "2026-07-15T04:30:00.000Z",
        },
      });

      insertCapture("capture-skipped", {
        status: "completed",
        resultTransactionId: null,
        postedAt: "2026-07-15T06:00:00.000Z",
        facts: { amountMinor: 1_200 },
      });
      const skipped = await stage([
        cafeRow("ALI-SKIPPED", { time: "2026-07-15 14:00:00", amount: "12.00" }),
      ]);
      expect(skipped.items[0]!.enrichmentData).toBeNull();
    });

    it("posts a row as its own transaction after the capture it enriched was voided", async () => {
      const { transactionId } = postedCaptureTransaction("enriched-then-voided");
      service.confirm(userId, (await stage([cafeRow("ALI-ENRICHED")])).batchId);
      const enriched = database.db.select().from(transactions).where(eq(transactions.id, transactionId)).get()!;
      createLedgerTransactionService(database.db).voidTransaction(userId, {
        operationId: "void-enriched",
        targets: [{ transactionId, expectedRevisionId: enriched.currentRevisionId! }],
      });

      const { batchId, items } = await stage([cafeRow("ALI-ENRICHED")]);
      expect(items[0]).toMatchObject({
        enrichmentData: null,
        duplicateStatus: "unique",
        decision: "import",
        warnings: [{ code: "VOIDED_BEFORE" }],
      });
      expect(service.confirm(userId, batchId).batch.createdCount).toBe(1);
      expect(evidenceRows()).toHaveLength(1);
      expect((await stage([cafeRow("ALI-ENRICHED")])).items[0]).toMatchObject({
        duplicateStatus: "duplicate",
        decision: "skip",
      });
    });

    it("ignores posted targets that were voided or amended away from the statement type, amount or currency", async () => {
      const voided = postedCaptureTransaction("voided-target");
      expect(
        createLedgerTransactionService(database.db).voidTransaction(userId, {
          operationId: "void-target",
          targets: [
            {
              transactionId: voided.transactionId,
              expectedRevisionId: voided.transaction.currentRevisionId!,
            },
          ],
        }).status,
      ).toBe("completed");
      const voidedStage = await stage([cafeRow("ALI-VOIDED")]);
      expect(voidedStage.items[0]!.enrichmentData).toBeNull();

      const amended = postedCaptureTransaction("amended-target");
      amend(amended.transactionId, { amountMinor: 3_590 });
      const amendedStage = await stage([cafeRow("ALI-AMENDED")]);
      expect(amendedStage.items[0]!.enrichmentData).toBeNull();

      const otherCurrency = postedCaptureTransaction("currency-target");
      amend(otherCurrency.transactionId, { currency: "USD" });
      expect((await stage([cafeRow("ALI-USD")])).items[0]!.enrichmentData).toBeNull();

      const income = postedCaptureTransaction("income-target");
      amend(income.transactionId, { type: "income", categoryId: null });
      expect((await stage([cafeRow("ALI-INCOME")])).items[0]!.enrichmentData).toBeNull();

      const kept = postedCaptureTransaction("kept-target");
      expect((await stage([cafeRow("ALI-KEPT")])).items[0]!.enrichmentData).toMatchObject({
        targetId: kept.transactionId,
      });
    });

    it("treats user-authored values as conflicts and leaves empty or matching values alone", async () => {
      insertCapture("capture-conflict", {
        facts: {
          merchantName: "My merchant",
          description: "Latte coffee",
          paymentMethod: null,
          categoryId: "other",
        },
        fieldOrigins: {
          merchantName: "quick_input",
          description: "manual_edit",
          paymentMethod: "user",
          categoryId: "manual_edit",
        },
      });

      const { items } = await stage([cafeRow("ALI-CONFLICT", { payment: "" })]);

      expect(items[0]).toMatchObject({ decision: "pending", duplicateStatus: "unique" });
      expect(items[0]!.enrichmentData).toMatchObject({
        status: "conflict",
        proposed: {
          merchantName: "Mountain Cafe",
          description: "Latte coffee",
          paymentMethod: null,
          categoryId: "food",
        },
        conflicts: ["merchantName", "categoryId"],
        resolutions: { description: "use_bill" },
      });
    });

    it("lets statement values replace parser, default and AI values, and protects values of unknown origin", async () => {
      insertCapture("capture-machine", {
        facts: {
          merchantName: "Parsed merchant",
          description: "Default description",
          paymentMethod: "Alipay",
          categoryId: "other",
        },
        fieldOrigins: {
          merchantName: "parser",
          description: "system_default",
          paymentMethod: "bill_enrichment",
          categoryId: "ai_suggestion",
        },
      });
      insertCapture("capture-legacy", {
        postedAt: "2026-07-15T06:00:00.000Z",
        facts: {
          amountMinor: 1_200,
          merchantName: "Legacy merchant",
          description: "Legacy description",
          paymentMethod: "Alipay",
          categoryId: "other",
        },
        fieldOrigins: null,
      });

      const { items } = await stage([
        cafeRow("ALI-MACHINE"),
        cafeRow("ALI-LEGACY", { time: "2026-07-15 14:00:00", amount: "12.00" }),
      ]);

      expect(items[0]!.enrichmentData).toMatchObject({
        status: "ready",
        conflicts: [],
      });
      expect(items[1]!.enrichmentData).toMatchObject({
        status: "conflict",
        conflicts: ["merchantName", "description", "paymentMethod", "categoryId"],
        resolutions: {},
      });
    });

    it("only flags fields where both sides have a different value, and adopts only non-empty statement values", async () => {
      insertCapture("capture-gaps", {
        facts: {
          merchantName: "My merchant",
          description: "My own note",
          paymentMethod: null,
          categoryId: "other",
        },
        fieldOrigins: {
          merchantName: "manual_edit",
          description: "manual_edit",
          paymentMethod: "manual_edit",
          categoryId: "categorization_rule",
        },
      });

      const { items } = await stage([
        "ALI-GAPS,2026-07-15 12:30:00,Mountain Cafe,,35.80,Expense,Transaction successful,Alipay balance",
      ]);

      expect(items[0]!.enrichmentData).toMatchObject({
        status: "conflict",
        proposed: {
          merchantName: "Mountain Cafe",
          description: null,
          paymentMethod: "Alipay balance",
        },
        conflicts: ["merchantName"],
      });
      expect(items[0]!.enrichmentData!.resolutions).toEqual({
        paymentMethod: "use_bill",
        categoryId: "use_bill",
      });
    });

    it("protects a value whose origin is the user", async () => {
      insertCapture("capture-user-note", {
        facts: { description: "My own note" },
        fieldOrigins: {
          merchantName: "parser",
          description: "user",
          paymentMethod: "system_default",
          categoryId: "categorization_rule",
        },
      });

      const { items } = await stage([cafeRow("ALI-USER-NOTE")]);

      expect(items[0]!.enrichmentData).toMatchObject({
        status: "conflict",
        conflicts: ["description"],
      });
    });

    it("protects fields a user amended on the posted transaction", async () => {
      const { transactionId } = postedCaptureTransaction("amended-merchant");
      amend(transactionId, { merchantName: "My corrected merchant" });

      const { items } = await stage([cafeRow("ALI-AMENDED-MERCHANT")]);

      expect(items[0]!.enrichmentData).toMatchObject({
        status: "conflict",
        targetKind: "transaction",
        current: {
          merchantName: "My corrected merchant",
          description: "Alipay payment notification",
        },
        conflicts: ["merchantName"],
        resolutions: {
          description: "use_bill",
          paymentMethod: "use_bill",
          categoryId: "use_bill",
        },
      });
    });
  });

  describe("ambiguous targets", () => {
    it("holds a row with several candidate targets for review and lists them", async () => {
      insertCapture("capture-a", { postedAt: "2026-07-15T04:27:00.000Z" });
      insertCapture("capture-b", { postedAt: "2026-07-15T04:33:00.000Z" });

      const { items } = await stage([cafeRow("ALI-AMBIGUOUS")]);

      expect(items[0]).toMatchObject({
        decision: "pending",
        duplicateStatus: "possible_duplicate",
        duplicateTransactionId: null,
        duplicateAssessmentDigest: null,
      });
      expect(items[0]!.enrichmentData).toEqual({
        status: "ambiguous",
        targetKind: null,
        targetId: null,
        captureId: null,
        targetVersion: null,
        current: null,
        proposed: {
          merchantName: "Mountain Cafe",
          description: "Latte coffee",
          paymentMethod: "Alipay balance",
          categoryId: "food",
        },
        conflicts: [],
        resolutions: {},
        candidateTargetIds: expect.arrayContaining(["capture-a", "capture-b"]),
      });
      expect(
        items[0]!.warnings.map((warning) =>
          localizeServerMessage(warning.message, "zh"),
        ),
      ).toEqual(["同一金额和时间段内有多条通知记录，无法自动补全"]);
    });

    it("holds every row that claims the same target and leaves other rows alone", async () => {
      insertCapture("capture-shared");
      insertCapture("capture-single", {
        postedAt: "2026-07-15T06:00:00.000Z",
        facts: { amountMinor: 1_200 },
      });

      const { items } = await stage([
        cafeRow("ALI-SHARED-1"),
        cafeRow("ALI-SHARED-2", { time: "2026-07-15 12:32:00" }),
        cafeRow("ALI-SINGLE", { time: "2026-07-15 14:00:00", amount: "12.00" }),
      ]);

      for (const [item, digest, message] of [
        [items[0]!, null, "多条账单记录匹配同一条通知记录，无法自动补全"],
        [items[1]!, expect.any(String), "可能与本批次第 3 行是同一笔交易"],
      ] as const) {
        expect(item).toMatchObject({
          decision: "pending",
          duplicateStatus: "possible_duplicate",
          duplicateTransactionId: null,
          duplicateAssessmentDigest: digest,
          enrichmentData: {
            status: "ambiguous",
            targetId: null,
            resolutions: {},
            candidateTargetIds: ["capture-shared"],
            proposed: { merchantName: "Mountain Cafe" },
          },
        });
        expect(
          item.warnings.map((warning) => [
            warning.code,
            localizeServerMessage(warning.message, "zh"),
          ]),
        ).toEqual([["DUPLICATE_MATCH", message]]);
      }
      expect(items[2]).toMatchObject({
        decision: "import",
        enrichmentData: { status: "ready", targetId: "capture-single" },
      });
    });

    it("holds rows that conflict on the same target too", async () => {
      insertCapture("capture-shared-conflict", {
        facts: { merchantName: "My merchant" },
        fieldOrigins: {
          merchantName: "manual_edit",
          description: "system_default",
          paymentMethod: "system_default",
          categoryId: "categorization_rule",
        },
      });

      const { items } = await stage([
        cafeRow("ALI-CONFLICT-1"),
        cafeRow("ALI-CONFLICT-2", { time: "2026-07-15 12:33:00" }),
      ]);

      expect(items.map((item) => item.enrichmentData?.status)).toEqual([
        "ambiguous",
        "ambiguous",
      ]);
    });

    it("imports an ambiguous row anyway through either review command", async () => {
      insertCapture("capture-anyway-a", { postedAt: "2026-07-15T04:27:00.000Z" });
      insertCapture("capture-anyway-b", { postedAt: "2026-07-15T04:33:00.000Z" });
      insertCapture("capture-anyway-c", { postedAt: "2026-07-15T08:00:00.000Z" });
      insertCapture("capture-anyway-d", { postedAt: "2026-07-15T08:02:00.000Z" });
      const { batchId, items } = await stage([
        cafeRow("ALI-ANYWAY-EDIT"),
        cafeRow("ALI-ANYWAY-DECIDE", { time: "2026-07-15 16:01:00" }),
      ]);
      const [edited, decided] = items;

      expect(
        service.updateItem(userId, batchId, edited!.id, {
          type: "expense",
          amount: "35.80",
          currency: "CNY",
          merchantName: "Mountain Cafe",
          description: "Latte coffee",
          categoryId: null,
          transactionTime: "2026-07-15T04:30:00.000Z",
          paymentMethod: "Alipay balance",
          platformTransactionId: "ALI-ANYWAY-EDIT",
          status: "Transaction successful",
          decision: "import_anyway",
        }),
      ).toMatchObject({
        decision: "import_anyway",
        duplicateStatus: "possible_duplicate",
        duplicateAssessmentDigest: null,
        enrichmentData: { status: "ambiguous" },
      });
      expect(service.setItemDecision(userId, batchId, decided!.id, "import")).toBe("pending");
      expect(service.setItemDecision(userId, batchId, decided!.id, "import_anyway")).toBe(
        "import_anyway",
      );

      const review = service.confirm(userId, batchId);
      expect(review.items.map((item) => item.resultCode)).toEqual(["IMPORTED", "IMPORTED"]);
      expect(confirmationVersion(batchId)).toBe(1);
      expect(
        database.db
          .select({ status: notificationCaptures.status })
          .from(notificationCaptures)
          .all(),
      ).toEqual(Array.from({ length: 4 }, () => ({ status: "reviewing" })));
    });

    it("binds importing an ambiguous row anyway to the duplicate it may repeat", async () => {
      const posted = postedCaptureTransaction("posted-near");
      insertCapture("capture-near", { postedAt: "2026-07-15T04:33:00.000Z" });
      const { batchId, items } = await stage([
        cafeRow("ALI-AMBIGUOUS-POSTED"),
        cafeRow("ALI-AMBIGUOUS-EDITED", { time: "2026-07-15 12:30:10" }),
      ]);

      for (const item of items) {
        expect(item).toMatchObject({
          decision: "pending",
          duplicateStatus: "possible_duplicate",
          duplicateTransactionId: posted.transactionId,
          duplicateAssessmentDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
          enrichmentData: { status: "ambiguous" },
        });
        expect(
          item.warnings.map((warning) => [
            warning.code,
            localizeServerMessage(warning.message, "zh"),
          ]),
        ).toEqual([["DUPLICATE_MATCH", "30 秒内金额相同，但商户或支付渠道不同或缺失"]]);
      }
      service.setItemDecision(userId, batchId, items[0]!.id, "import_anyway");
      const edited = service.updateItem(userId, batchId, items[1]!.id, {
        type: "expense",
        amount: "35.80",
        currency: "CNY",
        merchantName: "Corner Kiosk",
        description: "Latte coffee",
        categoryId: null,
        transactionTime: "2026-07-15T04:30:10.000Z",
        paymentMethod: "Alipay balance",
        platformTransactionId: "ALI-AMBIGUOUS-EDITED",
        status: "Transaction successful",
        decision: "import_anyway",
      });
      expect(edited).toMatchObject({
        decision: "import_anyway",
        duplicateStatus: "possible_duplicate",
        duplicateTransactionId: posted.transactionId,
        duplicateAssessmentDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      });

      const review = service.confirm(userId, batchId);
      expect(review.items.map((item) => item.resultCode)).toEqual(["IMPORTED", "IMPORTED"]);
      expect(confirmationVersion(batchId)).toBe(1);
      const overrides = database.db
        .select({ duplicateOverride: transactionRevisions.duplicateOverride })
        .from(transactionRevisions)
        .innerJoin(transactions, eq(transactions.id, transactionRevisions.transactionId))
        .where(eq(transactions.importBatchId, batchId))
        .all();
      expect(overrides.map((row) => row.duplicateOverride?.assessmentDigest).sort()).toEqual(
        [items[0]!.duplicateAssessmentDigest, edited.duplicateAssessmentDigest].sort(),
      );
    });

    it("lets rows that claim the same target carry their own duplicate assessment", async () => {
      const posted = postedCaptureTransaction("posted-shared");

      const { items } = await stage([
        cafeRow("ALI-SHARED-POSTED-1"),
        cafeRow("ALI-SHARED-POSTED-2", { time: "2026-07-15 12:34:00" }),
      ]);

      expect(items[0]).toMatchObject({
        duplicateStatus: "possible_duplicate",
        duplicateTransactionId: posted.transactionId,
        duplicateAssessmentDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
        enrichmentData: { status: "ambiguous", candidateTargetIds: [posted.transactionId] },
      });
      expect(items[1]).toMatchObject({
        duplicateStatus: "possible_duplicate",
        duplicateTransactionId: null,
        duplicateAssessmentDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
        enrichmentData: { status: "ambiguous", candidateTargetIds: [posted.transactionId] },
      });
      expect(
        items[1]!.warnings.map((warning) => localizeServerMessage(warning.message, "zh")),
      ).toEqual(["可能与本批次第 3 行是同一笔交易"]);
    });

    it("does not match a row against one that only completes a captured payment", async () => {
      insertCapture("capture-completed");

      const { items } = await stage([
        cafeRow("ALI-COMPLETES", { time: "2026-07-15 12:34:00" }),
        cafeRow("ALI-SEPARATE", { time: "2026-07-15 12:36:00" }),
      ]);

      expect(items[0]).toMatchObject({ enrichmentData: { targetId: "capture-completed" } });
      expect(items[1]).toMatchObject({
        enrichmentData: null,
        duplicateStatus: "unique",
        decision: "import",
      });
    });

    it("keeps the copy of a row skipped when an edit turns that row into an enrichment", async () => {
      const { batchId, items } = await stage([cafeRow("ALI-COPY"), cafeRow("ALI-COPY")]);
      expect(items[1]).toMatchObject({ duplicateStatus: "duplicate", decision: "skip" });
      insertCapture("capture-late");

      const edited = service.updateItem(userId, batchId, items[0]!.id, {
        type: "expense",
        amount: "35.80",
        currency: "CNY",
        merchantName: "Mountain Cafe on the hill",
        description: "Latte coffee",
        categoryId: null,
        transactionTime: "2026-07-15T04:30:00.000Z",
        paymentMethod: "Alipay balance",
        platformTransactionId: "ALI-COPY",
        status: "Transaction successful",
        decision: "import",
      });
      expect(edited.enrichmentData).toMatchObject({ targetId: "capture-late" });
      expect(service.getReview(userId, batchId).items[1]).toMatchObject({ decision: "skip" });

      service.confirm(userId, batchId);
      expect(database.db.select().from(transactions).all()).toHaveLength(1);
    });

    it("leaves the copy to the user when its original is moved to another payment and enriches that one", async () => {
      const { batchId, items } = await stage([cafeRow("ALI-FIRST"), cafeRow("ALI-SECOND")]);
      expect(items[1]).toMatchObject({ duplicateStatus: "duplicate", decision: "skip" });
      insertCapture("capture-other", { postedAt: "2026-07-15T05:00:00.000Z" });

      const edited = service.updateItem(userId, batchId, items[0]!.id, {
        type: "expense",
        amount: "35.80",
        currency: "CNY",
        merchantName: "Mountain Cafe",
        description: "Latte coffee",
        categoryId: null,
        transactionTime: "2026-07-15T05:00:00.000Z",
        paymentMethod: "Alipay balance",
        platformTransactionId: "ALI-FIRST",
        status: "Transaction successful",
        decision: "import",
      });
      expect(edited.enrichmentData).toMatchObject({ targetId: "capture-other" });
      expect(service.getReview(userId, batchId).items[1]).toMatchObject({
        duplicateStatus: "unique",
        decision: "skip",
        warnings: [{ code: "COPY_SKIPPED" }],
      });
    });

    describe("rows that repeat the transaction ID of an enriching row", () => {
      const listedAmounts = () =>
        database.db
          .select({ amount: transactions.amountMinor })
          .from(transactions)
          .all()
          .map((row) => row.amount);

      function edited(overrides: Partial<ImportItemEditInput> = {}): ImportItemEditInput {
        return {
          type: "expense",
          amount: "35.80",
          currency: "CNY",
          merchantName: "Mountain Cafe",
          description: "Latte coffee",
          categoryId: null,
          transactionTime: "2026-07-15T04:30:00.000Z",
          paymentMethod: "Alipay balance",
          platformTransactionId: "ALI-REPEAT",
          status: "Transaction successful",
          decision: "import",
          ...overrides,
        };
      }

      it.each([
        ["after", [cafeRow("ALI-REPEAT"), cafeRow("ALI-REPEAT", { amount: "20.00" })], 1],
        ["before", [cafeRow("ALI-REPEAT", { amount: "20.00" }), cafeRow("ALI-REPEAT")], 0],
      ])("skips one with another amount listed %s it", async (_position, rows, repeated) => {
        insertCapture("capture-repeat");
        const { batchId, items } = await stage(rows);

        expect(items[1 - repeated]).toMatchObject({
          decision: "import",
          enrichmentData: { targetId: "capture-repeat" },
        });
        expect(items[repeated]).toMatchObject({
          decision: "skip",
          duplicateStatus: "duplicate",
          warnings: [{ code: "DUPLICATE_MATCH", matchedItemId: items[1 - repeated]!.id }],
        });
        expect(service.setItemDecision(userId, batchId, items[repeated]!.id, "import_anyway")).toBe("skip");

        service.confirm(userId, batchId);
        expect(listedAmounts()).toEqual([3_580]);
      });

      it("enriches once when both rows match a captured payment", async () => {
        insertCapture("capture-first");
        insertCapture("capture-second", { postedAt: "2026-07-15T06:00:00.000Z" });
        const { batchId, items } = await stage([
          cafeRow("ALI-REPEAT"),
          cafeRow("ALI-REPEAT", { time: "2026-07-15 14:00:00" }),
        ]);
        expect(items.map((item) => item.decision)).toEqual(["import", "skip"]);

        service.confirm(userId, batchId);
        expect(listedAmounts()).toEqual([3_580]);
        expect(evidenceRows()).toHaveLength(1);
      });

      it("enriches from a row that is listed twice", async () => {
        insertCapture("capture-listed-twice");
        const { batchId, items } = await stage([cafeRow("ALI-REPEAT"), cafeRow("ALI-REPEAT")]);
        expect(items.map((item) => item.decision)).toEqual(["import", "skip"]);

        service.confirm(userId, batchId);
        expect(listedAmounts()).toEqual([3_580]);
        expect(evidenceRows()).toHaveLength(1);
      });

      it("still posts a refund listed under the transaction ID of its purchase", async () => {
        insertCapture("capture-refunded");
        const { batchId } = await stage([
          cafeRow("ALI-REPEAT"),
          cafeRow("ALI-REPEAT", { time: "2026-07-16 09:00:00", type: "Refund" }),
        ]);
        service.confirm(userId, batchId);
        expect(
          database.db
            .select({ type: transactions.type })
            .from(transactions)
            .all()
            .map((row) => row.type)
            .sort(),
        ).toEqual(["expense", "refund"]);
      });

      it("skips the other row when an edit turns one into an enrichment", async () => {
        insertCapture("capture-after-edit");
        const { batchId, items } = await stage([
          cafeRow("ALI-REPEAT", { amount: "20.00" }),
          cafeRow("ALI-OTHER", { amount: "35.00" }),
        ]);
        service.updateItem(userId, batchId, items[1]!.id, edited());
        expect(service.getReview(userId, batchId).items.map((item) => item.decision)).toEqual([
          "skip",
          "import",
        ]);

        service.confirm(userId, batchId);
        expect(listedAmounts()).toEqual([3_580]);
      });

      it("skips a row edited to match a second captured payment under the same ID", async () => {
        insertCapture("capture-first");
        insertCapture("capture-second", { postedAt: "2026-07-15T06:00:00.000Z" });
        const { batchId, items } = await stage([
          cafeRow("ALI-REPEAT"),
          cafeRow("ALI-REPEAT", { amount: "20.00", time: "2026-07-15 14:00:00" }),
        ]);
        expect(
          service.updateItem(
            userId,
            batchId,
            items[1]!.id,
            edited({ transactionTime: "2026-07-15T06:00:00.000Z" }),
          ),
        ).toMatchObject({ decision: "skip", duplicateStatus: "duplicate" });

        service.confirm(userId, batchId);
        expect(evidenceRows()).toHaveLength(1);
      });

      it("posts one of them whichever the user skips and brings back", async () => {
        insertCapture("capture-toggled");
        const { batchId, items } = await stage([
          cafeRow("ALI-REPEAT"),
          cafeRow("ALI-REPEAT", { amount: "20.00" }),
        ]);
        const [enriching, repeated] = items.map((item) => item.id);
        const decisions = () =>
          service.getReview(userId, batchId).items.map((item) => item.decision);

        service.setItemDecision(userId, batchId, enriching!, "skip");
        expect(decisions()).toEqual(["skip", "skip"]);
        service.setItemDecision(userId, batchId, repeated!, "import");
        expect(decisions()).toEqual(["skip", "import"]);
        service.setItemDecision(userId, batchId, enriching!, "import");
        expect(decisions()).toEqual(["import", "skip"]);

        service.confirm(userId, batchId);
        expect(listedAmounts()).toEqual([3_580]);
      });

      it("does not bring back an enriching row whose ID another one took over", async () => {
        insertCapture("capture-first", {
          facts: { merchantName: "My merchant" },
          fieldOrigins: {
            merchantName: "manual_edit",
            description: "system_default",
            paymentMethod: "system_default",
            categoryId: "categorization_rule",
          },
        });
        insertCapture("capture-second", { postedAt: "2026-07-15T06:00:00.000Z" });
        const { batchId, items } = await stage([
          cafeRow("ALI-REPEAT"),
          cafeRow("ALI-REPEAT", { time: "2026-07-15 14:00:00" }),
        ]);
        service.setItemDecision(userId, batchId, items[0]!.id, "skip");
        service.updateItem(
          userId,
          batchId,
          items[1]!.id,
          edited({ transactionTime: "2026-07-15T06:00:00.000Z" }),
        );

        expect(
          service.setEnrichmentResolution(userId, batchId, items[0]!.id, { merchantName: "use_bill" }),
        ).toMatchObject({ decision: "skip", duplicateStatus: "duplicate" });
        service.confirm(userId, batchId);
        expect(evidenceRows()).toHaveLength(1);
      });
    });

    describe("a statement imported again", () => {
      it("does not enrich a late capture with a payment the first import posted", async () => {
        const first = await stage([cafeRow("ALI-AGAIN")]);
        service.confirm(userId, first.batchId);
        const posted = database.db.select().from(transactions).get()!;
        amend(posted.id, { merchantName: "Coffee with a friend" });
        insertCapture("capture-uploaded-late", { postedAt: "2026-07-15T04:31:00.000Z" });

        const second = await stage([cafeRow("ALI-AGAIN")]);
        expect(second.items[0]).toMatchObject({
          enrichmentData: null,
          duplicateStatus: "duplicate",
          duplicateTransactionId: posted.id,
          decision: "skip",
        });
        service.confirm(userId, second.batchId);
        expect(database.db.select().from(transactions).all()).toHaveLength(1);
      });

      it("refuses to enrich with a payment another batch posted during review", async () => {
        const first = await stage([cafeRow("ALI-AGAIN")]);
        insertCapture("capture-uploaded-late", { postedAt: "2026-07-15T04:31:00.000Z" });
        const second = await stage([cafeRow("ALI-AGAIN")]);
        service.confirm(userId, first.batchId);
        amend(database.db.select().from(transactions).get()!.id, {
          merchantName: "Coffee with a friend",
        });

        expect(confirmError(second.batchId)).toMatchObject({
          code: "ENRICHMENT_TARGET_CHANGED",
          status: 409,
        });
        expect(database.db.select().from(transactions).all()).toHaveLength(1);
      });
    });

    it("completes a payment whose ID a transfer in the same statement also has", async () => {
      insertCapture("capture-with-transfer");
      const { batchId, items } = await stage([
        cafeRow("ALI-SHARED", { type: "Excluded from income and expenses", amount: "20.00" }),
        cafeRow("ALI-SHARED"),
      ]);
      expect(items.map((item) => item.decision)).toEqual(["import", "import"]);

      expect(service.confirm(userId, batchId).batch).toMatchObject({ status: "completed" });
      expect(
        database.db.select().from(transactions).all().map((row) => [row.type, row.amountMinor]).sort(),
      ).toEqual([["expense", 3_580], ["transfer", 2_000]]);
    });

    it("does not look for a target for a closed statement row", async () => {
      insertCapture("capture-closed");

      const { items } = await stage([
        cafeRow("ALI-CLOSED", { status: "Transaction closed" }),
      ]);

      expect(items[0]).toMatchObject({
        enrichmentData: null,
        decision: "skip",
      });
    });
  });

  describe("review commands", () => {
    function edit(overrides: Partial<ImportItemEditInput> = {}): ImportItemEditInput {
      return {
        type: "expense",
        amount: "35.80",
        currency: "CNY",
        merchantName: "Mountain Cafe",
        description: "Latte coffee",
        categoryId: null,
        transactionTime: "2026-07-15T04:30:00.000Z",
        paymentMethod: "Alipay balance",
        platformTransactionId: "ALI-EDIT",
        status: "Transaction successful",
        decision: "import",
        ...overrides,
      };
    }

    it("re-matches targets when a row is edited", async () => {
      insertCapture("capture-edit");
      insertCapture("capture-other-a", { postedAt: "2026-07-15T08:00:00.000Z" });
      insertCapture("capture-other-b", { postedAt: "2026-07-15T08:02:00.000Z" });
      const { batchId, items } = await stage([
        cafeRow("ALI-EDIT", { time: "2026-07-15 20:00:00" }),
      ]);
      expect(items[0]!.enrichmentData).toBeNull();
      const itemId = items[0]!.id;

      expect(service.updateItem(userId, batchId, itemId, edit())).toMatchObject({
        decision: "import",
        duplicateStatus: "unique",
        warnings: [],
        enrichmentData: { status: "ready", targetId: "capture-edit" },
      });
      expect(
        service.updateItem(userId, batchId, itemId, edit({ decision: "skip" })).decision,
      ).toBe("skip");

      expect(
        service.updateItem(
          userId,
          batchId,
          itemId,
          edit({ transactionTime: "2026-07-15T08:01:00.000Z", decision: "import_anyway" }),
        ).decision,
      ).toBe("import_anyway");
      const ambiguous = service.updateItem(
        userId,
        batchId,
        itemId,
        edit({ transactionTime: "2026-07-15T08:01:00.000Z" }),
      );
      expect(ambiguous).toMatchObject({
        decision: "pending",
        duplicateStatus: "possible_duplicate",
        duplicateTransactionId: null,
        duplicateAssessmentDigest: null,
        enrichmentData: { status: "ambiguous" },
      });
      expect(
        ambiguous.warnings.map((warning) => [
          warning.code,
          localizeServerMessage(warning.message, "zh"),
        ]),
      ).toEqual([["DUPLICATE_MATCH", "同一金额和时间段内有多条通知记录，无法自动补全"]]);

      const fingerprintInput = {
        source: "alipay" as const,
        type: "expense" as const,
        amountMinor: 3_580,
        currency: "CNY",
        merchantName: "Mountain Cafe",
        transactionTime: "2026-07-10T04:30:00.000Z",
      };
      database.db
        .insert(transactions)
        .values({
          id: "alipay-posted",
          userId,
          ...fingerprintInput,
          platformTransactionId: "ALI-POSTED",
          createdAt: fingerprintInput.transactionTime,
          updatedAt: fingerprintInput.transactionTime,
          fingerprint: createTransactionFingerprint(fingerprintInput),
          duplicateStatus: "unique",
          needsReview: false,
        })
        .run();
      expect(
        service.updateItem(
          userId,
          batchId,
          itemId,
          edit({
            transactionTime: "2026-07-15T08:01:00.000Z",
            platformTransactionId: "ALI-POSTED",
            decision: "import_anyway",
          }),
        ),
      ).toMatchObject({
        decision: "skip",
        duplicateStatus: "duplicate",
        duplicateTransactionId: "alipay-posted",
        enrichmentData: { status: "ambiguous" },
      });
    });

    it("keeps an edited row pending while its enrichment has a conflict", async () => {
      insertCapture("capture-edit-conflict", {
        facts: { merchantName: "My merchant" },
        fieldOrigins: {
          merchantName: "manual_edit",
          description: "system_default",
          paymentMethod: "system_default",
          categoryId: "categorization_rule",
        },
      });
      const { batchId, items } = await stage([
        cafeRow("ALI-EDIT-CONFLICT", { time: "2026-07-15 20:00:00" }),
      ]);

      expect(
        service.updateItem(userId, batchId, items[0]!.id, edit()),
      ).toMatchObject({
        decision: "pending",
        enrichmentData: { status: "conflict", conflicts: ["merchantName"] },
      });
    });

    it("resolves conflicts field by field and only then imports", async () => {
      insertCapture("capture-resolve", {
        facts: { merchantName: "My merchant", description: "My note" },
        fieldOrigins: {
          merchantName: "manual_edit",
          description: "manual_edit",
          paymentMethod: "system_default",
          categoryId: "categorization_rule",
        },
      });
      const { batchId, items } = await stage([cafeRow("ALI-RESOLVE")]);
      const itemId = items[0]!.id;
      expect(service.getReview(userId, batchId).issueCounts.unresolvedEnrichment).toBe(1);
      expect(
        refusal(() => service.setItemDecision(userId, batchId, itemId, "import")),
      ).toEqual({
        code: "UNRESOLVED_ENRICHMENT_CONFLICT",
        status: 409,
        message: "请先为每个字段选择保留当前值或采用账单值",
      });

      const partial = service.setEnrichmentResolution(userId, batchId, itemId, {
        merchantName: "keep_current",
      });
      expect(partial).toMatchObject({
        id: itemId,
        decision: "pending",
        enrichmentData: {
          status: "conflict",
          resolutions: {
            merchantName: "keep_current",
            paymentMethod: "use_bill",
            categoryId: "use_bill",
          },
        },
      });

      const resolved = service.setEnrichmentResolution(userId, batchId, itemId, {
        description: "use_bill",
      });
      expect(resolved).toMatchObject({
        decision: "import",
        enrichmentData: {
          status: "ready",
          resolutions: {
            merchantName: "keep_current",
            description: "use_bill",
          },
        },
      });
      expect(service.getReview(userId, batchId).issueCounts.unresolvedEnrichment).toBe(0);
      expect(service.setItemDecision(userId, batchId, itemId, "skip")).toBe("skip");
    });

    it("refuses resolutions for rows without an actionable target", async () => {
      insertCapture("capture-x", { postedAt: "2026-07-15T08:00:00.000Z" });
      insertCapture("capture-y", { postedAt: "2026-07-15T08:02:00.000Z" });
      const { batchId, items } = await stage([
        cafeRow("ALI-PLAIN", { time: "2026-07-15 12:00:00", amount: "9.00" }),
        cafeRow("ALI-AMBIG", { time: "2026-07-15 16:01:00" }),
      ]);

      for (const item of items) {
        expect(
          refusal(() =>
            service.setEnrichmentResolution(userId, batchId, item.id, {
              merchantName: "use_bill",
            }),
          ),
        ).toEqual({
          code: "ITEM_NOT_ENRICHMENT_CONFLICT",
          status: 409,
          message: "该记录没有需要处理的补全冲突",
        });
      }
      expect(
        refusal(() => service.setEnrichmentResolution(userId, batchId, "missing-item", {})),
      ).toEqual({
        code: "ITEM_NOT_FOUND",
        status: 404,
        message: "导入记录不存在",
      });
      expect(
        refusal(() =>
          service.setEnrichmentResolution(otherUserId, batchId, items[0]!.id, {}),
        ),
      ).toEqual({
        code: "ITEM_NOT_FOUND",
        status: 404,
        message: "导入记录不存在",
      });

      service.setItemDecision(userId, batchId, items[1]!.id, "skip");
      service.confirm(userId, batchId);
      expect(
        refusal(() => service.setEnrichmentResolution(userId, batchId, items[0]!.id, {})),
      ).toEqual({
        code: "BATCH_NOT_EDITABLE",
        status: 409,
        message: "导入批次已不可编辑",
      });
    });
  });

  describe("posting", () => {
    it("posts a pending capture with the adopted statement values and links the evidence", async () => {
      const captureId = await ingestCapture("post-capture");
      const { batchId, items } = await stage([cafeRow("ALI-CAPTURE", { payment: "" })]);
      const { fileId } = database.db
        .select()
        .from(importBatches)
        .where(eq(importBatches.id, batchId))
        .get()!;

      const review = service.confirm(userId, batchId);

      const capture = database.db
        .select()
        .from(notificationCaptures)
        .where(eq(notificationCaptures.id, captureId))
        .get()!;
      expect(capture).toMatchObject({
        status: "completed",
        fieldOrigins: {
          merchantName: "bill_enrichment",
          description: "bill_enrichment",
          paymentMethod: "system_default",
          categoryId: "bill_enrichment",
        },
      });
      expect(review.items[0]).toMatchObject({
        resultCode: "ENRICHED_CAPTURE_POSTED",
        resultTransactionId: capture.resultTransactionId,
        duplicateStatus: "unique",
        duplicateTransactionId: null,
      });
      expect(evidenceRows()).toEqual([
        {
          id: expect.any(String),
          userId,
          transactionId: capture.resultTransactionId,
          importItemId: items[0]!.id,
          fileId,
          source: "alipay",
          platformTransactionId: "ALI-CAPTURE",
          platformStatus: "Transaction successful",
          createdAt: expect.any(String),
        },
      ]);
      expect(review.batch).toMatchObject({
        importedCount: 1,
        createdCount: 0,
        enrichedCount: 1,
      });
    });

    it("keeps the current value when a blank statement field is marked to use the bill", async () => {
      const captureId = await ingestCapture("blank-statement-field");
      const { batchId, items } = await stage([cafeRow("ALI-BLANK", { payment: "" })]);
      service.setEnrichmentResolution(userId, batchId, items[0]!.id, {
        paymentMethod: "use_bill",
      });

      service.confirm(userId, batchId);

      const capture = database.db
        .select()
        .from(notificationCaptures)
        .where(eq(notificationCaptures.id, captureId))
        .get()!;
      expect(capture.fieldOrigins).toMatchObject({ paymentMethod: "system_default" });
      expect(
        database.db
          .select({ paymentMethod: transactions.paymentMethod })
          .from(transactions)
          .where(eq(transactions.id, capture.resultTransactionId!))
          .get(),
      ).toEqual({ paymentMethod: "Alipay" });
    });

    it("posts the other rows once an unresolved conflict row is skipped", async () => {
      insertCapture("capture-skip-conflict", {
        facts: { merchantName: "My merchant" },
        fieldOrigins: {
          merchantName: "manual_edit",
          description: "system_default",
          paymentMethod: "system_default",
          categoryId: "categorization_rule",
        },
      });
      const { batchId, items } = await stage([
        cafeRow("ALI-SKIP-CONFLICT"),
        cafeRow("ALI-PLAIN-POST", { time: "2026-07-15 18:00:00", amount: "9.00" }),
      ]);
      expect(items[0]!.enrichmentData?.status).toBe("conflict");
      expect(items[1]!.enrichmentData).toBeNull();

      expect(confirmError(batchId).status).toBe(409);
      expect(database.db.select().from(postingConfirmations).all()).toEqual([]);

      service.setItemDecision(userId, batchId, items[0]!.id, "skip");
      const review = service.confirm(userId, batchId);

      expect(review.items.map((item) => item.resultCode)).toEqual([
        "SKIPPED_BY_USER",
        "IMPORTED",
      ]);
      expect(database.db.select().from(postingConfirmations).all()).toEqual([
        expect.objectContaining({ postedCount: 1, skippedCount: 0 }),
      ]);
      expect(
        database.db
          .select({
            status: notificationCaptures.status,
            merchantName: notificationCaptures.normalizedData,
          })
          .from(notificationCaptures)
          .where(eq(notificationCaptures.id, "capture-skip-conflict"))
          .get(),
      ).toMatchObject({
        status: "reviewing",
        merchantName: { merchantName: "My merchant" },
      });
    });

    it("skips an enrichment row without touching the capture", async () => {
      const captureId = await ingestCapture("skip-capture");
      const { batchId, items } = await stage([cafeRow("ALI-SKIP-ENRICH")]);
      service.setItemDecision(userId, batchId, items[0]!.id, "skip");

      const review = service.confirm(userId, batchId);

      expect(review.items[0]).toMatchObject({
        resultCode: "SKIPPED_BY_USER",
        resultTransactionId: null,
      });
      expect(review.batch).toMatchObject({ skippedCount: 1, enrichedCount: 0 });
      expect(
        database.db
          .select({ status: notificationCaptures.status })
          .from(notificationCaptures)
          .where(eq(notificationCaptures.id, captureId))
          .get(),
      ).toEqual({ status: "reviewing" });
      expect(database.db.select().from(transactions).all()).toEqual([]);
      expect(evidenceRows()).toEqual([]);
    });

    it("rolls back when the capture would now be a possible duplicate", async () => {
      await ingestCapture("capture-now-duplicate");
      const { batchId } = await stage([cafeRow("ALI-NOW-DUP")]);
      const fingerprintInput = {
        source: "manual" as const,
        type: "expense" as const,
        amountMinor: 3_580,
        currency: "CNY",
        merchantName: "Mountain Cafe",
        transactionTime: "2026-07-15T04:32:00.000Z",
      };
      database.db
        .insert(transactions)
        .values({
          id: "manual-near",
          userId,
          ...fingerprintInput,
          createdAt: fingerprintInput.transactionTime,
          updatedAt: fingerprintInput.transactionTime,
          fingerprint: createTransactionFingerprint(fingerprintInput),
          duplicateStatus: "unique",
          needsReview: false,
        })
        .run();

      expect(confirmError(batchId)).toEqual({
        code: "ENRICHMENT_NEEDS_REVIEW",
        status: 409,
        message: "通知候选的重复状态已变化，请重新核对",
      });
      expect(database.db.select().from(transactions).all()).toHaveLength(1);
      expect(evidenceRows()).toEqual([]);
      expect(
        service.getReview(userId, batchId).batch.status,
      ).toBe("reviewing");
    });

    it("rolls back when the enriched capture would now duplicate a posted transaction", async () => {
      const captureId = await ingestCapture("capture-now-exact");
      const { batchId } = await stage([cafeRow("ALI-NOW-EXACT")]);
      const fingerprintInput = {
        source: "alipay" as const,
        type: "expense" as const,
        amountMinor: 3_580,
        currency: "CNY",
        merchantName: "Mountain Cafe",
        transactionTime: "2026-07-15T04:30:00.000Z",
      };
      database.db
        .insert(transactions)
        .values({
          id: "alipay-exact",
          userId,
          ...fingerprintInput,
          createdAt: fingerprintInput.transactionTime,
          updatedAt: fingerprintInput.transactionTime,
          fingerprint: createTransactionFingerprint(fingerprintInput),
          duplicateStatus: "unique",
          needsReview: false,
        })
        .run();

      expect(confirmError(batchId)).toEqual({
        code: "ENRICHMENT_NEEDS_REVIEW",
        status: 409,
        message: "通知候选的重复状态已变化，请重新核对",
      });
      expect(
        database.db
          .select({ status: notificationCaptures.status })
          .from(notificationCaptures)
          .where(eq(notificationCaptures.id, captureId))
          .get(),
      ).toEqual({ status: "reviewing" });
      expect(evidenceRows()).toEqual([]);
    });

    it("enriches a capture even when a separate fixed expense has the same amount", async () => {
      const { transactionId } = postedCaptureTransaction("near-bill");
      const fixed = createRecurringExpenseService(database.db);
      const now = new Date("2026-07-16T05:00Z");
      const zone = "Asia/Shanghai";
      fixed.create(userId, { name: "Studio", cadence: "monthly", dayOfMonth: 16, monthOfYear: null,
        amountMinor: 3580, merchantName: null, categoryId: null }, now, zone);
      const [item] = fixed.list(userId, now, zone).pending;
      fixed.resolve(userId, item.id, { action: "post", version: item.version, date: item.dueDate,
        acknowledgedTransactionIds: [transactionId] }, now, zone);
      const { batchId } = await stage([cafeRow("ALI-NEAR-BILL")]);
      expect(service.confirm(userId, batchId).items[0]).toMatchObject({
        resultCode: "ENRICHED_TRANSACTION", resultTransactionId: transactionId,
      });
    });

    it("amends a posted transaction with the chosen values and keeps its provenance", async () => {
      const { captureId, transactionId } = postedCaptureTransaction("amend-target");
      amend(transactionId, { merchantName: "My merchant" });
      const { batchId, items } = await stage([cafeRow("ALI-AMEND")]);
      service.setEnrichmentResolution(userId, batchId, items[0]!.id, {
        merchantName: "keep_current",
      });

      const review = service.confirm(userId, batchId);

      expect(review.items[0]).toMatchObject({
        resultCode: "ENRICHED_TRANSACTION",
        resultTransactionId: transactionId,
      });
      expect(
        database.db
          .select()
          .from(transactions)
          .where(eq(transactions.id, transactionId))
          .get(),
      ).toMatchObject({
        amountMinor: 3_580,
        transactionTime: "2026-07-15T04:30:00.000Z",
        merchantName: "My merchant",
        description: "Latte coffee",
        paymentMethod: "Alipay balance",
        categoryId: "food",
        revisionNumber: 3,
      });
      expect(
        database.db
          .select()
          .from(transactionRevisions)
          .where(eq(transactionRevisions.transactionId, transactionId))
          .all()
          .at(-1),
      ).toMatchObject({
        kind: "amendment",
        operationId: `file-import-enrichment:${items[0]!.id}`,
        provenanceSnapshot: { kind: "notification_capture", captureId },
      });
      expect(database.db.select().from(merchantCategoryRules).all()).toEqual([]);
      expect(evidenceRows()).toEqual([
        expect.objectContaining({
          transactionId,
          platformTransactionId: "ALI-AMEND",
        }),
      ]);
    });

    it("refuses to enrich a transaction that changed after review", async () => {
      const { transactionId, transaction } =
        postedCaptureTransaction("changed-target");
      const { batchId } = await stage([cafeRow("ALI-CHANGED")]);

      for (const change of [
        { amountMinor: 3_590 },
        { currency: "USD" },
        { transactionTime: "2026-07-15T04:31:00.000Z" },
        { voidedAt: "2026-07-15T06:00:00.000Z" },
        { currentRevisionId: null },
      ]) {
        database.db
          .update(transactions)
          .set({ ...transaction, ...change })
          .where(eq(transactions.id, transactionId))
          .run();
        expect(confirmError(batchId)).toEqual({
          code: "ENRICHMENT_TARGET_CHANGED",
          status: 409,
          message: "待补全的交易已变化，请重新核对",
        });
      }
      expect(evidenceRows()).toEqual([]);
      expect(
        database.db
          .select()
          .from(transactionRevisions)
          .where(eq(transactionRevisions.transactionId, transactionId))
          .all(),
      ).toHaveLength(1);
    });

    it("refuses to enrich a transaction whose new values would make it a possible duplicate", async () => {
      const { transactionId } = postedCaptureTransaction("dup-target");
      const { batchId } = await stage([cafeRow("ALI-AMEND-DUP")]);
      const fingerprintInput = {
        source: "manual" as const,
        type: "expense" as const,
        amountMinor: 3_580,
        currency: "CNY",
        merchantName: "Mountain Cafe",
        transactionTime: "2026-07-15T04:33:00.000Z",
      };
      database.db
        .insert(transactions)
        .values({
          id: "manual-same-merchant",
          userId,
          ...fingerprintInput,
          createdAt: fingerprintInput.transactionTime,
          updatedAt: fingerprintInput.transactionTime,
          fingerprint: createTransactionFingerprint(fingerprintInput),
          duplicateStatus: "unique",
          needsReview: false,
        })
        .run();

      expect(confirmError(batchId)).toEqual({
        code: "ENRICHMENT_TARGET_CHANGED",
        status: 409,
        message: "待补全交易的版本或重复状态已变化，请重新核对",
      });
      expect(
        database.db
          .select({ merchantName: transactions.merchantName })
          .from(transactions)
          .where(eq(transactions.id, transactionId))
          .get(),
      ).toEqual({ merchantName: null });
      expect(
        database.db
          .select({ status: importItems.resultCode })
          .from(importItems)
          .all(),
      ).toEqual([{ status: null }]);
    });
  });
});
