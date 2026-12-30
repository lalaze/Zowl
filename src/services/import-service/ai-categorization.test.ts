import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createDatabase } from "@/db/client";
import { categories, merchantCategoryRules, transactions, users } from "@/db/schema";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import type {
  AiCategorizationProvider,
  AiCategorizationRuntime,
  AiCategoryBatchInput,
  AiCategoryResult,
} from "@/services/ai-categorization-service";
import { createLocalFileStorage } from "@/services/file-storage-service";
import { createImportService, ImportServiceError } from "@/services/import-service";
import type { NormalizedImportTransaction } from "@/services/import-service/types";

const userId = "ai-user";
const otherUserId = "other-ai-user";

type Verdict = { categoryId: string | null; confidence: number; ambiguous?: boolean };

class ScriptedProvider implements AiCategorizationProvider {
  readonly name = "openai-compatible" as const;
  readonly sendsDataToThirdParty = false;
  readonly calls: AiCategoryBatchInput[] = [];
  whileAnswering?: () => Promise<unknown> | void;

  constructor(
    private readonly verdicts: Record<string, Verdict>,
    readonly enabled = true,
    readonly model = "scripted-model",
  ) {}

  async classifyBatch(input: AiCategoryBatchInput): Promise<AiCategoryResult[]> {
    this.calls.push(structuredClone(input));
    await this.whileAnswering?.();
    return input.items.flatMap((item) => {
      const verdict = this.verdicts[item.merchantName ?? ""];
      return verdict
        ? [
            {
              itemRef: item.itemRef,
              categoryId: verdict.categoryId,
              confidence: verdict.confidence,
              ambiguous: verdict.ambiguous ?? false,
              reason: "Scripted",
            },
          ]
        : [];
    });
  }
}

function runtime(
  provider: AiCategorizationProvider,
  fingerprint: string,
  batchSize = 20,
): AiCategorizationRuntime {
  return {
    provider,
    autoThreshold: 0.85,
    batchSize,
    configurationFingerprint: fingerprint,
    metadata: {
      mode: "local",
      providerLabel: `Scripted ${fingerprint.slice(0, 1)}`,
      configured: true,
      enabled: provider.enabled,
      sendsDataToThirdParty: false,
      model: provider.model,
      disclosure: "Test",
      retentionPolicy: "Test",
    },
  };
}

function alipayCsv(rows: string[]) {
  return [
    "Alipay transaction details",
    "Alipay transaction ID,Transaction creation time,Counterparty,Item name,Amount (CNY),Income/Expense,Transaction status,Payment method",
    ...rows,
  ].join("\n");
}

function row(id: string, merchant: string, hour: number, item = "Default item") {
  return `${id},2026-07-15 ${String(hour).padStart(2, "0")}:00:00,${merchant},${item},12.00,Expense,Transaction successful,Alipay balance`;
}

const fingerprintA = "a".repeat(64);
const fingerprintB = "b".repeat(64);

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

async function rejection(action: Promise<unknown>) {
  return localized(
    await action.then(
      () => new Error("expected a rejection"),
      (error: unknown) => error,
    ),
  );
}

describe("import AI category suggestions", () => {
  let database: ReturnType<typeof createDatabase>;
  let storageRoot: string;
  let currentRuntime: AiCategorizationRuntime;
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
      ])
      .run();
    storageRoot = await mkdtemp(path.join(tmpdir(), "zowl-ai-"));
    process.env.FILE_STORAGE_ROOT = storageRoot;
    currentRuntime = runtime(new ScriptedProvider({}), fingerprintA);
    service = createImportService(
      database.db,
      createLocalFileStorage(database.db),
      () => currentRuntime,
    );
  });

  afterEach(async () => {
    database.sqlite.close();
    await rm(storageRoot, { recursive: true, force: true });
    delete process.env.FILE_STORAGE_ROOT;
  });

  async function stage(rows: string[]) {
    const staged = await service.upload(
      userId,
      new File([alipayCsv(rows)], "statement.csv", { type: "text/csv" }),
    );
    return staged.batchId;
  }

  function useProvider(
    verdicts: Record<string, Verdict>,
    fingerprint = fingerprintA,
    batchSize = 20,
  ) {
    const provider = new ScriptedProvider(verdicts);
    currentRuntime = runtime(provider, fingerprint, batchSize);
    return provider;
  }

  function staged(batchId: string, merchant: string) {
    const item = service
      .getReview(userId, batchId)
      .items.find(
        (candidate) =>
          (candidate.normalizedData as NormalizedImportTransaction).merchantName ===
          merchant,
      )!;
    return {
      id: item.id,
      data: item.normalizedData as NormalizedImportTransaction,
    };
  }

  describe("classifyWithAi", () => {
    it("asks only about valid, unskipped rows that fell back to Other", async () => {
      const batchId = await stage([
        row("ALI-1", "Lumora Shop", 9),
        row("ALI-2", "Cedar Coffee", 10),
        row("ALI-3", "Skipped Shop", 11),
        "ALI-4,2026-07-15 12:00:00,Broken Shop,Item,12.00,Unknown,Transaction successful,Alipay balance",
        "ALI-5,2026-07-15 13:00:00,,,12.00,Expense,Transaction successful,Alipay balance",
      ]);
      service.setItemDecision(userId, batchId, staged(batchId, "Skipped Shop").id, "skip");
      const provider = useProvider({
        "Lumora Shop": { categoryId: "food", confidence: 0.85 },
      });

      const result = await service.classifyWithAi(userId, batchId);

      expect(result).toEqual({
        enabled: true,
        failed: false,
        errorCode: null,
        processed: 1,
        autoApplied: 1,
        needsReview: 0,
        remaining: 0,
      });
      expect(provider.calls).toHaveLength(1);
      expect(provider.calls[0]!.locale).toBe("en");
      expect(provider.calls[0]!.items.map((item) => item.merchantName)).toEqual([
        "Lumora Shop",
      ]);
      expect(staged(batchId, "Lumora Shop").data).toMatchObject({
        categoryId: "food",
        categoryName: "Food",
        categorySuggestion: {
          status: "auto_applied",
          categoryId: "food",
          categoryName: "Food",
          confidence: 0.85,
          configurationFingerprint: fingerprintA,
          model: "scripted-model",
        },
      });
      expect(staged(batchId, "Cedar Coffee").data.categorySuggestion).toBeUndefined();

      await service.classifyWithAi(userId, batchId);
      expect(provider.calls).toHaveLength(1);
    });

    it("keeps low-confidence or ambiguous suggestions for review and reports what is left", async () => {
      const batchId = await stage([
        row("ALI-LOW", "Low Shop", 9),
        row("ALI-AMB", "Ambiguous Shop", 10),
        row("ALI-NONE", "Unanswered Shop", 11),
      ]);
      useProvider({
        "Low Shop": { categoryId: "food", confidence: 0.84 },
        "Ambiguous Shop": { categoryId: "food", confidence: 0.99, ambiguous: true },
      });

      expect(await service.classifyWithAi(userId, batchId, "zh")).toEqual({
        enabled: true,
        failed: false,
        errorCode: null,
        processed: 2,
        autoApplied: 0,
        needsReview: 2,
        remaining: 1,
      });
      for (const merchant of ["Low Shop", "Ambiguous Shop"]) {
        expect(staged(batchId, merchant).data).toMatchObject({
          categoryId: "other",
          categoryName: "Other",
          categorySuggestion: { status: "needs_review", categoryId: "food" },
        });
      }
    });

    it("classifies at most one provider batch per request", async () => {
      const batchId = await stage([
        row("ALI-B1", "First Shop", 9),
        row("ALI-B2", "Second Shop", 10),
      ]);
      const verdicts = {
        "First Shop": { categoryId: "food", confidence: 0.9 },
        "Second Shop": { categoryId: "food", confidence: 0.9 },
      };
      useProvider(verdicts, fingerprintA, 1);

      expect(await service.classifyWithAi(userId, batchId)).toMatchObject({
        processed: 1,
        autoApplied: 1,
        remaining: 1,
      });
      expect(await service.classifyWithAi(userId, batchId)).toMatchObject({
        processed: 1,
        remaining: 0,
      });
    });

    it("reports a disabled provider without asking it", async () => {
      const batchId = await stage([row("ALI-OFF", "Lumora Shop", 9)]);
      const provider = new ScriptedProvider({}, false);
      currentRuntime = runtime(provider, fingerprintA);

      expect(await service.classifyWithAi(userId, batchId)).toEqual({
        enabled: false,
        failed: false,
        errorCode: null,
        processed: 0,
        autoApplied: 0,
        needsReview: 0,
        remaining: 1,
      });
      expect(provider.calls).toEqual([]);
      expect(service.getAiCategorizationMetadata(userId)).toBe(currentRuntime.metadata);
    });

    it("re-asks after a configuration change and drops the old auto-applied category", async () => {
      const batchId = await stage([row("ALI-RE", "Lumora Shop", 9)]);
      useProvider({ "Lumora Shop": { categoryId: "food", confidence: 0.95 } });
      await service.classifyWithAi(userId, batchId);
      expect(staged(batchId, "Lumora Shop").data.categoryId).toBe("food");

      useProvider(
        { "Lumora Shop": { categoryId: "food", confidence: 0.5 } },
        fingerprintB,
      );
      expect(await service.classifyWithAi(userId, batchId)).toMatchObject({
        processed: 1,
        needsReview: 1,
      });

      expect(staged(batchId, "Lumora Shop").data).toMatchObject({
        categoryId: "other",
        categoryName: "Other",
        categorySuggestion: {
          status: "needs_review",
          configurationFingerprint: fingerprintB,
        },
      });
    });

    it("keeps an adopted suggestion through a configuration change", async () => {
      const batchId = await stage([row("ALI-ADOPT", "Lumora Shop", 9)]);
      useProvider({ "Lumora Shop": { categoryId: "food", confidence: 0.5 } });
      await service.classifyWithAi(userId, batchId);
      const itemId = staged(batchId, "Lumora Shop").id;

      const adopted = service.adoptAiCategorySuggestion(userId, batchId, itemId);
      expect(adopted).toMatchObject({
        id: itemId,
        normalizedData: {
          categoryId: "food",
          categoryName: "Food",
          categorySuggestion: { status: "adopted", categoryId: "food" },
        },
      });
      expect(staged(batchId, "Lumora Shop").data).toEqual(adopted.normalizedData);

      const provider = useProvider(
        { "Lumora Shop": { categoryId: "other", confidence: 0.99 } },
        fingerprintB,
      );
      expect(await service.classifyWithAi(userId, batchId)).toMatchObject({
        processed: 0,
        remaining: 0,
      });
      expect(provider.calls).toEqual([]);
      expect(service.getReview(userId, batchId).items[0]!.normalizedData).toMatchObject({
        categoryId: "food",
        categorySuggestion: { status: "adopted" },
      });

      service.confirm(userId, batchId);
      expect(
        database.db
          .select({ categoryId: transactions.categoryId })
          .from(transactions)
          .where(eq(transactions.platformTransactionId, "ALI-ADOPT"))
          .get(),
      ).toEqual({ categoryId: "food" });
    });

    it("drops answers for rows edited or restaged while the model was answering", async () => {
      const batchId = await stage([
        row("ALI-EDITED", "Lumora Shop", 9),
        row("ALI-UNTOUCHED", "Juniper Shop", 10),
      ]);
      const provider = useProvider({
        "Lumora Shop": { categoryId: "food", confidence: 0.95 },
        "Juniper Shop": { categoryId: "food", confidence: 0.95 },
      });
      const edited = staged(batchId, "Lumora Shop");
      provider.whileAnswering = () => {
        service.updateItem(userId, batchId, edited.id, {
          type: "expense",
          amount: "12.00",
          currency: "CNY",
          merchantName: "Lumora Shop",
          description: "Edited item",
          categoryId: null,
          transactionTime: edited.data.transactionTime!,
          paymentMethod: edited.data.paymentMethod,
          platformTransactionId: edited.data.platformTransactionId,
          status: edited.data.status,
          decision: "import",
        });
      };

      expect(await service.classifyWithAi(userId, batchId)).toMatchObject({
        processed: 1,
        autoApplied: 1,
        remaining: 1,
      });
      const afterEdit = staged(batchId, "Lumora Shop").data;
      expect(afterEdit).toMatchObject({
        description: "Edited item",
        categoryId: "other",
      });
      expect(afterEdit).not.toHaveProperty("categorySuggestion");
      expect(staged(batchId, "Juniper Shop").data.categoryId).toBe("food");

      const generic = await service.upload(
        userId,
        new File(
          [
            [
              "When,Direction,Value,Who,Note",
              "2026-07-15 12:00:00,expense,12.30,Lumora Shop,Lunch",
            ].join("\n"),
          ],
          "generic.csv",
          { type: "text/csv" },
        ),
      );
      const mapping = {
        transactionTime: "When",
        type: "Direction",
        amount: "Value",
        merchantName: "Who",
        description: "Note",
      };
      await service.updateMapping(userId, generic.batchId, mapping);
      provider.whileAnswering = () =>
        service.updateMapping(userId, generic.batchId, mapping);

      expect(await service.classifyWithAi(userId, generic.batchId)).toMatchObject({
        processed: 0,
        remaining: 1,
      });
    });

    it("asks about rows left without any category when Other is missing", async () => {
      database.db
        .update(categories)
        .set({ name: "Miscellaneous" })
        .where(eq(categories.id, "other"))
        .run();
      const batchId = await stage([row("ALI-NO-OTHER", "Lumora Shop", 9)]);
      expect(staged(batchId, "Lumora Shop").data.categoryId).toBeNull();
      useProvider({ "Lumora Shop": { categoryId: "food", confidence: 0.95 } });

      expect(await service.classifyWithAi(userId, batchId)).toMatchObject({
        processed: 1,
        autoApplied: 1,
      });
      expect(staged(batchId, "Lumora Shop").data.categoryId).toBe("food");
    });

    it("asks about rows that name only a merchant or only an item", async () => {
      const batchId = await stage([
        row("ALI-MERCHANT-ONLY", "Solo Shop", 9, ""),
        "ALI-ITEM-ONLY,2026-07-15 10:00:00,,Mystery item,12.00,Expense,Transaction successful,Alipay balance",
      ]);
      const provider = useProvider({});

      await service.classifyWithAi(userId, batchId);

      expect(
        provider.calls[0]!.items.map((item) => [item.merchantName, item.description]),
      ).toEqual([
        ["Solo Shop", null],
        [null, "Mystery item"],
      ]);
    });

    it("leaves rows the user categorized unless they chose Other over a merchant rule", async () => {
      const now = "2026-07-15T00:00:00.000Z";
      database.db
        .insert(merchantCategoryRules)
        .values({
          id: "rule-ruled-shop",
          userId,
          categoryId: "food",
          normalizedMerchantName: "ruled shop",
          createdAt: now,
          updatedAt: now,
        })
        .run();
      const batchId = await stage([
        row("ALI-CHOSEN", "Chosen Shop", 9),
        row("ALI-RULED", "Ruled Shop", 10),
      ]);
      expect(staged(batchId, "Ruled Shop").data.categoryId).toBe("food");
      const choose = (merchant: string, categoryId: string) => {
        const { id, data } = staged(batchId, merchant);
        service.updateItem(userId, batchId, id, {
          type: "expense",
          amount: data.amount,
          currency: data.currency,
          merchantName: data.merchantName,
          description: data.description,
          categoryId,
          transactionTime: data.transactionTime!,
          paymentMethod: data.paymentMethod,
          platformTransactionId: data.platformTransactionId,
          status: data.status,
          decision: "import",
        });
      };
      choose("Chosen Shop", "food");
      choose("Ruled Shop", "other");
      const provider = useProvider({});

      await service.classifyWithAi(userId, batchId);

      expect(
        provider.calls.flatMap((call) => call.items.map((item) => item.merchantName)),
      ).toEqual(["Ruled Shop"]);
    });

    it("keeps the suggestion a concurrent request stored first", async () => {
      const batchId = await stage([row("ALI-RACE", "Lumora Shop", 9)]);
      const outer = useProvider({ "Lumora Shop": { categoryId: "food", confidence: 0.95 } });
      outer.whileAnswering = async () => {
        outer.whileAnswering = undefined;
        currentRuntime = runtime(
          new ScriptedProvider({ "Lumora Shop": { categoryId: "food", confidence: 0.5 } }),
          fingerprintA,
        );
        await service.classifyWithAi(userId, batchId);
      };

      expect(await service.classifyWithAi(userId, batchId)).toMatchObject({
        autoApplied: 0,
      });
      expect(staged(batchId, "Lumora Shop").data).toMatchObject({
        categoryId: "other",
        categorySuggestion: { status: "needs_review", confidence: 0.5 },
      });
    });

    it("leaves a batch confirmed while the model was answering as it was posted", async () => {
      const batchId = await stage([row("ALI-CONFIRMED", "Lumora Shop", 9)]);
      const provider = useProvider({
        "Lumora Shop": { categoryId: "food", confidence: 0.95 },
      });
      provider.whileAnswering = () => {
        service.confirm(userId, batchId);
      };

      expect(await service.classifyWithAi(userId, batchId)).toEqual({
        enabled: true,
        failed: false,
        errorCode: null,
        processed: 0,
        autoApplied: 0,
        needsReview: 0,
        remaining: 1,
      });
      const { data } = staged(batchId, "Lumora Shop");
      expect(data.categoryId).toBe("other");
      expect(data).not.toHaveProperty("categorySuggestion");
    });

    it("refuses unknown and finished batches", async () => {
      const batchId = await stage([row("ALI-DONE", "Lumora Shop", 9)]);

      expect(
        await rejection(service.classifyWithAi(otherUserId, batchId)),
      ).toEqual({
        code: "BATCH_NOT_FOUND",
        status: 404,
        message: "导入批次不存在",
      });
      service.confirm(userId, batchId);
      expect(
        await rejection(service.classifyWithAi(userId, batchId)),
      ).toEqual({
        code: "BATCH_NOT_EDITABLE",
        status: 409,
        message: "导入批次已不可编辑",
      });
    });
  });

  describe("adoptAiCategorySuggestion", () => {
    it("refuses rows without a usable or current suggestion", async () => {
      const batchId = await stage([
        row("ALI-NO-SUGGESTION", "Lumora Shop", 9),
        row("ALI-NO-CATEGORY", "Mystery Shop", 10),
        row("ALI-STALE", "Stale Shop", 11),
      ]);
      useProvider({
        "Mystery Shop": { categoryId: "unknown-category", confidence: 0.99 },
        "Stale Shop": { categoryId: "food", confidence: 0.5 },
      });
      await service.classifyWithAi(userId, batchId);
      const adopt = (merchant: string) => () =>
        service.adoptAiCategorySuggestion(
          userId,
          batchId,
          staged(batchId, merchant).id,
        );

      expect(refusal(adopt("Lumora Shop"))).toEqual({
        code: "AI_SUGGESTION_NOT_AVAILABLE",
        status: 409,
        message: "这笔交易没有可采用的 AI 分类建议",
      });
      expect(staged(batchId, "Mystery Shop").data.categorySuggestion).toMatchObject({
        categoryId: null,
        status: "needs_review",
      });
      expect(refusal(adopt("Mystery Shop"))).toEqual({
        code: "AI_SUGGESTION_NOT_AVAILABLE",
        status: 409,
        message: "这笔交易没有可采用的 AI 分类建议",
      });
      const staleId = staged(batchId, "Stale Shop").id;

      useProvider({}, fingerprintB);
      expect(
        refusal(() => service.adoptAiCategorySuggestion(userId, batchId, staleId)),
      ).toEqual({
        code: "AI_SUGGESTION_STALE",
        status: 409,
        message: "交易内容已变化，请重新获取 AI 分类建议",
      });
      expect(
        refusal(() => service.adoptAiCategorySuggestion(userId, batchId, "missing-item")),
      ).toEqual({
        code: "ITEM_NOT_FOUND",
        status: 404,
        message: "导入记录不存在",
      });
      expect(
        refusal(() => service.adoptAiCategorySuggestion(otherUserId, batchId, staleId)),
      ).toEqual({
        code: "BATCH_NOT_FOUND",
        status: 404,
        message: "导入批次不存在",
      });
    });
  });

  describe("stale suggestions", () => {
    it("shows and posts Other for a stale suggestion, and refuses to confirm when Other is gone", async () => {
      const batchId = await stage([
        row("ALI-STALE-1", "Lumora Shop", 9),
        row("ALI-KEYWORD", "Cedar Coffee", 10),
      ]);
      useProvider({ "Lumora Shop": { categoryId: "food", confidence: 0.95 } });
      await service.classifyWithAi(userId, batchId);
      useProvider({}, fingerprintB);

      expect(staged(batchId, "Lumora Shop").data).toMatchObject({
        categoryId: "other",
        categoryName: "Other",
      });
      expect(staged(batchId, "Cedar Coffee").data).toMatchObject({
        categoryId: "food",
      });

      database.db
        .update(categories)
        .set({ name: "Miscellaneous" })
        .where(eq(categories.id, "other"))
        .run();
      expect(staged(batchId, "Lumora Shop").data).toMatchObject({
        categoryId: "food",
        categoryName: "Food",
        categorySuggestion: undefined,
      });
      expect(
        refusal(() => service.confirm(userId, batchId)),
      ).toEqual({
        code: "CATEGORY_NOT_FOUND",
        status: 409,
        message: "缺少「Other」分类，无法让旧的 AI 建议失效",
      });

      database.db
        .update(categories)
        .set({ name: "Other" })
        .where(eq(categories.id, "other"))
        .run();
      service.confirm(userId, batchId);
      const invalidated = staged(batchId, "Lumora Shop").data;
      expect(invalidated.categoryId).toBe("other");
      expect(invalidated).not.toHaveProperty("categorySuggestion");
      const posted = Object.fromEntries(
        database.db
          .select({
            id: transactions.platformTransactionId,
            categoryId: transactions.categoryId,
          })
          .from(transactions)
          .all()
          .map((transaction) => [transaction.id, transaction.categoryId]),
      );
      expect(posted).toEqual({ "ALI-STALE-1": "other", "ALI-KEYWORD": "food" });
    });

    it("refuses to post when another writer changes the batch while stale suggestions are reset", async () => {
      const batchId = await stage([row("ALI-RACED", "Lumora Shop", 9)]);
      useProvider({ "Lumora Shop": { categoryId: "food", confidence: 0.95 } });
      await service.classifyWithAi(userId, batchId);
      useProvider({}, fingerprintB);
      database.sqlite.exec(
        "CREATE TRIGGER concurrent_confirm AFTER UPDATE ON import_items BEGIN UPDATE import_batches SET confirmation_version = confirmation_version + 1; END;",
      );

      expect(refusal(() => service.confirm(userId, batchId))).toEqual({
        code: "BATCH_CHANGED",
        status: 409,
        message: "导入批次已变化，请重新核对",
      });
      expect(database.db.select().from(transactions).all()).toEqual([]);

      database.sqlite.exec("DROP TRIGGER concurrent_confirm");
      expect(service.confirm(userId, batchId).batch.status).toBe("completed");
    });

    it("posts without an Other category when no suggestion is stale", async () => {
      database.db
        .update(categories)
        .set({ name: "Miscellaneous" })
        .where(eq(categories.id, "other"))
        .run();
      const batchId = await stage([row("ALI-NO-STALE", "Lumora Shop", 9)]);
      useProvider({ "Lumora Shop": { categoryId: "food", confidence: 0.95 } });
      await service.classifyWithAi(userId, batchId);

      expect(service.confirm(userId, batchId).batch.status).toBe("completed");
      expect(
        database.db
          .select({ categoryId: transactions.categoryId })
          .from(transactions)
          .all(),
      ).toEqual([{ categoryId: "food" }]);
    });

    it("leaves a confirmed batch as it was posted after the configuration changes", async () => {
      const batchId = await stage([row("ALI-KEPT", "Lumora Shop", 9)]);
      useProvider({ "Lumora Shop": { categoryId: "food", confidence: 0.95 } });
      await service.classifyWithAi(userId, batchId);
      service.confirm(userId, batchId);

      useProvider({}, fingerprintB);

      expect(staged(batchId, "Lumora Shop").data).toMatchObject({
        categoryId: "food",
        categorySuggestion: {
          status: "auto_applied",
          configurationFingerprint: fingerprintA,
        },
      });
    });
  });

  it("falls back to the user's saved AI settings when no runtime is given", async () => {
    const defaultService = createImportService(
      database.db,
      createLocalFileStorage(database.db),
    );
    const staged = await defaultService.upload(
      userId,
      new File([alipayCsv([row("ALI-DEFAULT", "Lumora Shop", 9)])], "statement.csv", {
        type: "text/csv",
      }),
    );

    expect(defaultService.getAiCategorizationMetadata(userId)).toMatchObject({
      enabled: false,
    });
    expect(
      await defaultService.classifyWithAi(userId, staged.batchId),
    ).toMatchObject({ enabled: false, processed: 0, remaining: 1 });
  });
});
