import path from "node:path";

import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDatabase } from "@/db/client";
import {
  categories,
  merchantCategoryRules,
  notificationCaptures,
  transactions,
  users,
} from "@/db/schema";
import { normalizeMerchantName } from "@/lib/merchant";
import type {
  AiCategorizationRuntime,
  AiCategoryBatchInput,
  AiCategoryResult,
  OrderDetailsInput,
  OrderDetailsResult,
} from "@/services/ai-categorization-service";
import { createNotificationCaptureService } from "@/services/notification-capture-service";

type Provider = {
  classifyBatch?: (input: AiCategoryBatchInput) => Promise<AiCategoryResult[]>;
  extractOrderDetails?: (input: OrderDetailsInput) => Promise<OrderDetailsResult>;
  enabled?: boolean;
};

describe("enriching captures on receipt", () => {
  let database: ReturnType<typeof createDatabase>;
  let sequence = 0;

  function runtime(provider: Provider): AiCategorizationRuntime {
    return {
      provider: {
        name: "openai-compatible",
        model: "stub-model",
        enabled: provider.enabled ?? true,
        sendsDataToThirdParty: false,
        classifyBatch: provider.classifyBatch ?? (async () => []),
        ...(provider.extractOrderDetails
          ? { extractOrderDetails: provider.extractOrderDetails }
          : {}),
      },
      autoThreshold: 0.85,
      batchSize: 20,
      configurationFingerprint: "stub-fingerprint",
      metadata: {
        mode: "local",
        providerLabel: "stub",
        configured: true,
        enabled: true,
        sendsDataToThirdParty: false,
        model: "stub-model",
        disclosure: "",
        retentionPolicy: "",
      },
    };
  }

  function seedCategories(userId: string, names: Array<[string, string]>) {
    const now = "2026-11-01T00:00:00.000Z";
    database.db
      .insert(categories)
      .values(
        names.map(([id, name], index) => ({
          id,
          userId,
          name,
          kind: "expense" as const,
          icon: "Tags",
          color: "#777777",
          isSystem: true,
          sortOrder: index,
          createdAt: now,
          updatedAt: now,
        })),
      )
      .run();
  }

  function seedUser(id: string) {
    const now = "2026-11-01T00:00:00.000Z";
    database.db
      .insert(users)
      .values({
        id,
        email: `${id}@example.com`,
        passwordHash: "test",
        displayName: id,
        timezone: "Asia/Shanghai",
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }

  function notification(merchantName: string | null, amountMinor = 1_500) {
    sequence += 1;
    return {
      idempotencyKey: sequence.toString(16).padStart(64, "0"),
      platform: "alipay",
      sourcePackage: "com.eg.android.AlipayGphone",
      postedAt: new Date(Date.UTC(2026, 10, 1) + sequence * 3_600_000).toISOString(),
      parserId: "alipay-payment-success",
      parserVersion: 1,
      evidenceDigest: "e".repeat(64),
      confidenceBasisPoints: 9_000,
      facts: { amountMinor, merchantName },
    };
  }

  function shoppingPage(
    lines: string[],
    overrides: { platform?: string; sourcePackage?: string; parserId?: string; merchantName?: string | null; amountMinor?: number } = {},
  ) {
    sequence += 1;
    return {
      idempotencyKey: sequence.toString(16).padStart(64, "0"),
      platform: overrides.platform ?? "taobao",
      sourcePackage: overrides.sourcePackage ?? "com.taobao.taobao",
      postedAt: new Date(Date.UTC(2026, 10, 1) + sequence * 3_600_000).toISOString(),
      parserId: overrides.parserId ?? "taobao_payment_page_v1",
      parserVersion: 1,
      evidenceDigest: "e".repeat(64),
      confidenceBasisPoints: 9_000,
      facts: {
        amountMinor: overrides.amountMinor ?? 2_400,
        merchantName: overrides.merchantName ?? null,
      },
      orderContext: { pages: [{ source: "node", lines }] },
    };
  }

  function details(overrides: Partial<OrderDetailsResult> = {}): OrderDetailsResult {
    return {
      shopName: null,
      items: [],
      categoryId: null,
      confidence: 0.95,
      ambiguous: false,
      reason: "stub",
      ...overrides,
    };
  }

  async function ingest(
    service: ReturnType<typeof createNotificationCaptureService>,
    events: unknown[],
    userId = "user-a",
  ) {
    const result = await service.ingest(userId, { events }, "zh");
    return result.items.map((item) => {
      if (item.status !== "accepted") throw new Error(`Not accepted: ${JSON.stringify(item)}`);
      return item.captureId;
    });
  }

  function suggestAll(categoryId: string, confidence = 0.95, ambiguous = false) {
    return vi.fn(async (input: AiCategoryBatchInput) =>
      input.items.map((item) => ({ itemRef: item.itemRef, categoryId, confidence, ambiguous, reason: "stub" })),
    );
  }

  beforeEach(() => {
    sequence = 0;
    database = createDatabase(":memory:");
    migrate(database.db, { migrationsFolder: path.resolve(process.cwd(), "drizzle") });
    seedUser("user-a");
    seedCategories("user-a", [
      ["other-a", "Other"],
      ["food-a", "餐饮"],
      ["shopping-a", "购物"],
      ["treats-a", "Treats"],
      ["gifts-a", "Gifts"],
    ]);
  });

  afterEach(() => database.sqlite.close());

  describe("AI categories", () => {
    it("asks the model once, about fallback captures only, and adopts confident answers", async () => {
      const classify = suggestAll("treats-a");
      const service = createNotificationCaptureService(database.db, runtime({ classifyBatch: classify }));
      database.db
        .insert(merchantCategoryRules)
        .values({
          id: "rule-a",
          userId: "user-a",
          categoryId: "gifts-a",
          normalizedMerchantName: normalizeMerchantName("Lantern Gift House")!,
          matchType: "exact",
          createdAt: "2026-11-01T00:00:00.000Z",
          updatedAt: "2026-11-01T00:00:00.000Z",
        })
        .run();

      const [keyword, learned, fallback, another] = await ingest(service, [
        notification("Hilltop Cafe"),
        notification("Lantern Gift House"),
        notification("Quiet Corner", 1_100),
        notification("Paper Crane Studio", 1_200),
      ]);

      expect(classify).toHaveBeenCalledTimes(1);
      expect(classify.mock.calls[0]![0].items.map((item) => item.merchantName)).toEqual([
        "Quiet Corner",
        "Paper Crane Studio",
      ]);
      expect(service.get("user-a", keyword!)).toMatchObject({
        categoryId: "food-a",
        fieldOrigins: { categoryId: "categorization_rule" },
      });
      expect(service.get("user-a", learned!)).toMatchObject({
        categoryId: "gifts-a",
        fieldOrigins: { categoryId: "categorization_rule" },
      });
      for (const captureId of [fallback!, another!]) {
        expect(service.get("user-a", captureId)).toMatchObject({
          categoryId: "treats-a",
          merchantName: expect.any(String),
          fieldOrigins: {
            merchantName: "parser",
            description: "system_default",
            paymentMethod: "system_default",
            categoryId: "ai_suggestion",
          },
        });
      }
    });

    it("asks about a capture no category fits at all", async () => {
      seedUser("user-c");
      seedCategories("user-c", [["treats-c", "Treats"]]);
      const classify = suggestAll("treats-c");
      const service = createNotificationCaptureService(database.db, runtime({ classifyBatch: classify }));

      const [captureId] = await ingest(service, [notification("Quiet Corner")], "user-c");

      expect(classify).toHaveBeenCalledTimes(1);
      expect(service.get("user-c", captureId!)).toMatchObject({
        categoryId: "treats-c",
        fieldOrigins: { categoryId: "ai_suggestion" },
      });
    });

    it("leaves exact duplicates out of categorization", async () => {
      const classify = suggestAll("treats-a");
      const service = createNotificationCaptureService(database.db, runtime({ classifyBatch: classify }));
      const original = notification("Quiet Corner");
      const [first] = await ingest(service, [original]);
      service.confirm("user-a", first!, { decision: "post", version: service.get("user-a", first!).confirmationVersion });
      classify.mockClear();

      const [duplicate] = await ingest(service, [{ ...original, idempotencyKey: "d".repeat(64) }]);

      expect(classify).not.toHaveBeenCalled();
      expect(service.get("user-a", duplicate!)).toMatchObject({
        duplicateStatus: "duplicate",
        categoryId: "other-a",
        fieldOrigins: { categoryId: "categorization_rule" },
      });
    });

    it("keeps the fallback for ambiguous, foreign or missing answers", async () => {
      const classify = vi.fn(async (input: AiCategoryBatchInput) => {
        const byMerchant: Record<string, Omit<AiCategoryResult, "itemRef">> = {
          "Quiet Corner": { categoryId: "treats-a", confidence: 0.99, ambiguous: true, reason: "stub" },
          "Paper Crane Studio": { categoryId: "other-b", confidence: 0.99, ambiguous: false, reason: "stub" },
          "Lantern Gift House": { categoryId: "gifts-a", confidence: 0.99, ambiguous: false, reason: "stub" },
        };
        return input.items.flatMap((item) => {
          const answer = byMerchant[item.merchantName ?? ""];
          return answer ? [{ itemRef: item.itemRef, ...answer }] : [];
        });
      });
      const service = createNotificationCaptureService(database.db, runtime({ classifyBatch: classify }));

      const [unanswered, ambiguous, foreign, answered] = await ingest(service, [
        notification("Moonlit Kiosk", 1_000),
        notification("Quiet Corner", 1_100),
        notification("Paper Crane Studio", 1_200),
        notification("Lantern Gift House", 1_300),
      ]);

      for (const captureId of [unanswered!, ambiguous!, foreign!]) {
        expect(service.get("user-a", captureId)).toMatchObject({
          categoryId: "other-a",
          fieldOrigins: { categoryId: "categorization_rule" },
        });
      }
      expect(service.get("user-a", answered!)).toMatchObject({
        categoryId: "gifts-a",
        fieldOrigins: { categoryId: "ai_suggestion" },
      });
    });

    it("leaves a capture alone when the user settles it while the model classifies it", async () => {
      const service: ReturnType<typeof createNotificationCaptureService> = createNotificationCaptureService(
        database.db,
        runtime({
          classifyBatch: async (input) => {
            const pending = service.list("user-a", {}).items[0]!;
            service.confirm("user-a", pending.id, { decision: "post" });
            return input.items.map((item) => ({
              itemRef: item.itemRef,
              categoryId: "treats-a",
              confidence: 0.99,
              ambiguous: false,
              reason: "stub",
            }));
          },
        }),
      );

      const [captureId] = await ingest(service, [notification("Quiet Corner")]);

      expect(service.get("user-a", captureId!)).toMatchObject({
        status: "completed",
        resultCode: "IMPORTED",
        categoryId: "other-a",
        fieldOrigins: { categoryId: "categorization_rule" },
      });
      expect(database.db.select().from(transactions).get()?.categoryId).toBe("other-a");
    });

    it("keeps a correction the user makes while the model classifies the capture", async () => {
      const service: ReturnType<typeof createNotificationCaptureService> = createNotificationCaptureService(
        database.db,
        runtime({
          classifyBatch: async (input) => {
            const pending = service.list("user-a", {}).items[0]!;
            service.edit("user-a", pending.id, {
              amountMinor: 2_600,
              merchantName: "Quiet Corner Books",
              description: pending.description,
              categoryId: null,
              transactionTime: pending.transactionTime,
              paymentMethod: pending.paymentMethod,
            });
            return input.items.map((item) => ({
              itemRef: item.itemRef,
              categoryId: "treats-a",
              confidence: 0.99,
              ambiguous: false,
              reason: "stub",
            }));
          },
        }),
      );

      const [captureId] = await ingest(service, [notification("Quiet Corner")]);

      expect(service.get("user-a", captureId!)).toMatchObject({
        status: "reviewing",
        amountMinor: 2_600,
        merchantName: "Quiet Corner Books",
        categoryId: "other-a",
        fieldOrigins: { merchantName: "manual_edit", categoryId: "categorization_rule" },
        confirmationVersion: 2,
      });
    });

    it("does not call a disabled provider", async () => {
      const classify = suggestAll("treats-a");
      const service = createNotificationCaptureService(
        database.db,
        runtime({ classifyBatch: classify, enabled: false }),
      );
      const [captureId] = await ingest(service, [notification("Quiet Corner")]);
      expect(classify).not.toHaveBeenCalled();
      expect(service.get("user-a", captureId!).categoryId).toBe("other-a");
    });

    it("resolves the provider for the uploading user", async () => {
      seedUser("user-c");
      seedCategories("user-c", [["other-c", "Other"], ["treats-c", "Treats"]]);
      const resolved: string[] = [];
      const service = createNotificationCaptureService(database.db, (userId) => {
        resolved.push(userId);
        return runtime({ classifyBatch: suggestAll(`treats-${userId.slice(-1)}`), enabled: userId === "user-c" });
      });

      const [mine] = await ingest(service, [notification("Quiet Corner")]);
      const [theirs] = await ingest(service, [notification("Quiet Corner")], "user-c");
      await ingest(service, [notification("Hilltop Cafe")]);

      expect(resolved).toEqual(["user-a", "user-c"]);
      expect(service.get("user-a", mine!).categoryId).toBe("other-a");
      expect(service.get("user-c", theirs!).categoryId).toBe("treats-c");
    });
  });

  describe("order details", () => {
    const lines = ["Pine Needle Workshop", "Linen notebook A5 dotted", "规格: 2本装", "¥12.00", "提交订单"];

    it("classifies other payments while a receipt is still being read", async () => {
      const order = Promise.withResolvers<OrderDetailsResult>();
      const classify = suggestAll("treats-a");
      const service = createNotificationCaptureService(database.db, runtime({
        classifyBatch: classify, extractOrderDetails: () => order.promise,
      }));
      const processing = ingest(service, [shoppingPage(lines), notification("Quiet Corner")]);
      const started = classify.mock.calls.length;
      order.resolve(details());
      const [, other] = await processing;
      expect(started).toBe(1);
      expect(classify).toHaveBeenCalledTimes(1);
      expect(service.get("user-a", other!).categoryId).toBe("treats-a");
    });

    it("acknowledges the batch before the phone times out and ignores late model results", async () => {
      vi.useFakeTimers();
      const reply = Promise.withResolvers<OrderDetailsResult>();
      try {
        const service = createNotificationCaptureService(database.db, runtime({
          extractOrderDetails: () => reply.promise,
        }));
        const processing = ingest(service, [shoppingPage(lines)]);
        let acknowledged = false;
        void processing.then(() => { acknowledged = true; });
        await vi.advanceTimersByTimeAsync(85_000);
        const beforePhoneTimeout = acknowledged;
        reply.resolve(details({
          shopName: "Pine Needle Workshop",
          items: [{ name: "Linen notebook A5 dotted", spec: null, quantity: 1, price: 12 }],
        }));
        const [id] = await processing;
        await vi.advanceTimersByTimeAsync(1);
        expect(beforePhoneTimeout).toBe(true);
        expect(service.get("user-a", id!)).toMatchObject({ orderDetails: null, status: "reviewing" });
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps the parser's merchant and stores the model and configuration that read the goods", async () => {
      const service = createNotificationCaptureService(
        database.db,
        runtime({
          extractOrderDetails: async () =>
            details({
              shopName: "Pine Needle Workshop",
              items: [{ name: "Linen notebook A5 dotted", spec: "2本装", quantity: 1, price: 12 }],
            }),
        }),
      );

      const [captureId] = await ingest(service, [
        shoppingPage(lines, {
          platform: "pupu",
          sourcePackage: "com.pupumall.customer",
          parserId: "pupu_payment_page_v1",
          merchantName: "Orchard Lane Seller",
        }),
      ]);

      expect(service.get("user-a", captureId!)).toMatchObject({
        merchantName: "Orchard Lane Seller",
        description: "Linen notebook A5 dotted",
        fieldOrigins: { merchantName: "parser", description: "ai_suggestion" },
        orderDetails: {
          shopName: "Pine Needle Workshop",
          items: [{ name: "Linen notebook A5 dotted", spec: "2本装", quantity: 1, priceMinor: 1_200 }],
        },
      });
      const stored = database.db.select().from(notificationCaptures).get()!.orderDetails;
      expect(stored).toMatchObject({ model: "stub-model", configurationFingerprint: "stub-fingerprint" });
      expect(Number.isNaN(Date.parse(stored!.extractedAt))).toBe(false);
    });

    it("reads each candidate's own pages when an upload carries several", async () => {
      const extract = vi.fn(async (input: OrderDetailsInput) => {
        const text = input.pages.flatMap((page) => page.lines).join(" ");
        return details({
          items: text.includes("notebook")
            ? [{ name: "Linen notebook A5 dotted", spec: null, quantity: 1, price: null }]
            : [{ name: "Ceramic tea cup", spec: null, quantity: 1, price: null }],
        });
      });
      const service = createNotificationCaptureService(database.db, runtime({ extractOrderDetails: extract }));

      const [notebook, cup] = await ingest(service, [
        shoppingPage(lines),
        shoppingPage(["Ceramic tea cup", "提交订单"], { amountMinor: 3_100 }),
      ]);

      expect(extract).toHaveBeenCalledTimes(2);
      expect(extract.mock.calls.map(([input]) => input.amountMinor)).toEqual([2_400, 3_100]);
      expect(service.get("user-a", notebook!).description).toBe("Linen notebook A5 dotted");
      expect(service.get("user-a", cup!).description).toBe("Ceramic tea cup");
    });

    it("prefers the model's confident category to a keyword in the goods", async () => {
      const service = createNotificationCaptureService(
        database.db,
        runtime({
          extractOrderDetails: async () =>
            details({
              items: [{ name: "挂耳咖啡 礼盒", spec: null, quantity: 1, price: null }],
              categoryId: "gifts-a",
            }),
        }),
      );
      const [captureId] = await ingest(service, [shoppingPage(["挂耳咖啡 礼盒", "提交订单"])]);
      expect(service.get("user-a", captureId!)).toMatchObject({
        categoryId: "gifts-a",
        fieldOrigins: { categoryId: "ai_suggestion" },
      });
    });

    it("falls back to a keyword in the goods, then to the category it had", async () => {
      const service = createNotificationCaptureService(
        database.db,
        runtime({
          extractOrderDetails: async (input) =>
            details({
              items: [{ name: input.pages[0]!.lines[0]!, spec: null, quantity: 1, price: null }],
            }),
        }),
      );
      const [coffee, notebook] = await ingest(service, [
        shoppingPage(["挂耳咖啡 礼盒", "提交订单"]),
        shoppingPage(["Linen notebook A5 dotted", "提交订单"], { platform: "jd", sourcePackage: "com.jingdong.app.mall", parserId: "jd_payment_page_v1" }),
      ]);
      expect(service.get("user-a", coffee!)).toMatchObject({
        categoryId: "food-a",
        fieldOrigins: { categoryId: "categorization_rule" },
      });
      expect(service.get("user-a", notebook!)).toMatchObject({
        description: "Linen notebook A5 dotted",
        categoryId: "shopping-a",
        fieldOrigins: { categoryId: "categorization_rule" },
      });
    });

    it("does not read the goods of an exact duplicate", async () => {
      const extract = vi.fn(async () =>
        details({ items: [{ name: "Linen notebook A5 dotted", spec: null, quantity: 1, price: null }] }),
      );
      const service = createNotificationCaptureService(database.db, runtime({ extractOrderDetails: extract }));
      const page = shoppingPage(lines);
      const [first] = await ingest(service, [{ ...page, orderContext: undefined }]);
      service.confirm("user-a", first!, { decision: "post" });

      const [duplicate] = await ingest(service, [{ ...page, idempotencyKey: "d".repeat(64) }]);

      expect(extract).not.toHaveBeenCalled();
      expect(service.get("user-a", duplicate!)).toMatchObject({
        duplicateStatus: "duplicate",
        description: "淘宝支付成功页",
        orderDetails: null,
      });
      expect(database.db.select().from(transactions).all()).toHaveLength(1);
    });

    it("acknowledges the upload and logs no page text when every enrichment step fails", async () => {
      class ProviderOutage extends Error {
        override name = "ProviderOutage";
      }
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const service = createNotificationCaptureService(database.db, () => {
          throw new ProviderOutage(`could not read ${lines.join(" ")}`);
        });
        database.sqlite.exec("DROP TABLE notification_capture_settings");

        const result = await service.ingest(
          "user-a",
          { events: [shoppingPage(lines), notification("Quiet Corner")] },
          "en",
        );

        expect(result.items).toEqual([
          expect.objectContaining({ status: "accepted", reviewStatus: "reviewing", resultCode: null }),
          expect.objectContaining({ status: "accepted", reviewStatus: "reviewing", resultCode: null }),
        ]);
        expect(logged).toHaveBeenCalledTimes(3);
        const output = JSON.stringify(logged.mock.calls);
        expect(output).not.toContain("Pine Needle");
        expect(output).not.toContain("notebook");
        expect(logged.mock.calls.slice(0, 2).map((call) => call[1])).toEqual(["ProviderOutage", "ProviderOutage"]);
        expect(logged.mock.calls[2]![1]).toBe("SqliteError");
      } finally {
        logged.mockRestore();
      }
    });

    it("logs a thrown non-error without its content", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const service = createNotificationCaptureService(database.db, () => {
          throw `could not read ${lines.join(" ")}`;
        });
        const result = await service.ingest(
          "user-a",
          { events: [shoppingPage(lines), notification("Quiet Corner")] },
          "en",
        );
        expect(result.items[0]).toMatchObject({ status: "accepted" });
        expect(logged.mock.calls.map((call) => call[1])).toEqual(["unknown", "unknown"]);
        expect(JSON.stringify(logged.mock.calls)).not.toContain("Pine Needle");
      } finally {
        logged.mockRestore();
      }
    });

    it("leaves a capture alone when the user settles it while the model reads its goods", async () => {
      const service: ReturnType<typeof createNotificationCaptureService> = createNotificationCaptureService(
        database.db,
        runtime({
          extractOrderDetails: async () => {
            const pending = service.list("user-a", {}).items[0]!;
            service.confirm("user-a", pending.id, { decision: "skip" });
            return details({
              shopName: "Pine Needle Workshop",
              items: [{ name: "Linen notebook A5 dotted", spec: null, quantity: 1, price: null }],
            });
          },
        }),
      );
      service.updateSettings("user-a", { autoPostPaymentPages: true });

      const [captureId] = await ingest(service, [shoppingPage(lines)]);

      expect(service.get("user-a", captureId!)).toMatchObject({
        status: "completed",
        resultCode: "SKIPPED_BY_USER",
        merchantName: null,
        description: "淘宝支付成功页",
        orderDetails: null,
      });
      expect(database.db.select().from(transactions).all()).toHaveLength(0);
    });

    it("keeps a correction the user makes while the model reads the goods", async () => {
      const service: ReturnType<typeof createNotificationCaptureService> = createNotificationCaptureService(
        database.db,
        runtime({
          extractOrderDetails: async () => {
            const pending = service.list("user-a", {}).items[0]!;
            service.edit("user-a", pending.id, {
              amountMinor: 2_450,
              merchantName: "Orchard Lane Seller",
              description: "Two notebooks",
              categoryId: "gifts-a",
              transactionTime: pending.transactionTime,
              paymentMethod: pending.paymentMethod,
            });
            return details({
              shopName: "Pine Needle Workshop",
              items: [{ name: "Linen notebook A5 dotted", spec: null, quantity: 1, price: null }],
              categoryId: "treats-a",
            });
          },
        }),
      );

      const [captureId] = await ingest(service, [shoppingPage(lines)]);

      expect(service.get("user-a", captureId!)).toMatchObject({
        status: "reviewing",
        amountMinor: 2_450,
        merchantName: "Orchard Lane Seller",
        description: "Two notebooks",
        categoryId: "gifts-a",
        fieldOrigins: {
          merchantName: "manual_edit",
          description: "manual_edit",
          categoryId: "manual_edit",
        },
      });
    });

    it("reads order pages for payment-app success pages too", async () => {
      const extract = vi.fn(async () =>
        details({ items: [{ name: "Linen notebook A5 dotted", spec: null, quantity: 1, price: null }] }),
      );
      const service = createNotificationCaptureService(database.db, runtime({ extractOrderDetails: extract }));
      const [captureId] = await ingest(service, [
        shoppingPage(lines, {
          platform: "alipay",
          sourcePackage: "com.eg.android.AlipayGphone",
          parserId: "alipay_payment_page_ocr_v1",
        }),
      ]);
      expect(extract).toHaveBeenCalledTimes(1);
      expect(service.get("user-a", captureId!).description).toBe("Linen notebook A5 dotted");
    });
  });
});
