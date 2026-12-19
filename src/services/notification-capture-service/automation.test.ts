import path from "node:path";

import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

import { createDatabase } from "@/db/client";
import { categories, transactions, users } from "@/db/schema";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import { createLedgerTransactionService } from "@/services/ledger-transaction";
import { createNotificationCaptureService } from "@/services/notification-capture-service";

type Service = ReturnType<typeof createNotificationCaptureService>;
type Platform = "alipay" | "wechat" | "cmb" | "taobao" | "pinduoduo" | "jd" | "pupu" | "xianyu";

const sourcePackages: Record<Platform, string> = {
  alipay: "com.eg.android.AlipayGphone",
  wechat: "com.tencent.mm",
  cmb: "cmb.pb",
  taobao: "com.taobao.taobao",
  pinduoduo: "com.xunmeng.pinduoduo",
  jd: "com.jingdong.app.mall",
  pupu: "com.pupumall.customer",
  xianyu: "com.taobao.idlefish",
};

const notificationParsers: Partial<Record<Platform, string>> = {
  alipay: "alipay-payment-success",
  wechat: "wechat-payment-success",
  cmb: "cmb_debit_v1",
};

describe("automatic posting on receipt", () => {
  let database: ReturnType<typeof createDatabase>;
  let service: Service;
  let sequence = 0;

  function nextKey() {
    sequence += 1;
    return sequence.toString(16).padStart(64, "0");
  }

  function event(
    options: {
      platform?: Platform;
      page?: boolean;
      amountMinor?: number;
      merchantName?: string | null;
      postedAt?: string;
      idempotencyKey?: string;
    } = {},
  ) {
    const platform = options.platform ?? "alipay";
    const idempotencyKey = options.idempotencyKey ?? nextKey();
    return {
      idempotencyKey,
      platform,
      sourcePackage: sourcePackages[platform],
      postedAt:
        options.postedAt ??
        new Date(Date.UTC(2026, 6, 1) + sequence * 3_600_000).toISOString(),
      parserId:
        options.page || !notificationParsers[platform]
          ? `${platform}_payment_page_v1`
          : notificationParsers[platform],
      parserVersion: 1,
      evidenceDigest: "e".repeat(64),
      confidenceBasisPoints: 9_000,
      facts: {
        amountMinor: options.amountMinor ?? 1_200,
        merchantName:
          options.merchantName === undefined ? "Hilltop Bakery" : options.merchantName,
      },
    };
  }

  async function receive(options: Parameters<typeof event>[0] = {}, userId = "user-a") {
    const item = (await service.ingest(userId, { events: [event(options)] })).items[0]!;
    if (item.status !== "accepted") throw new Error(`Not accepted: ${JSON.stringify(item)}`);
    return item;
  }

  async function autoPostTimes(count: number, options: Parameters<typeof event>[0] = {}, userId = "user-a") {
    for (let index = 0; index < count; index += 1) {
      expect((await receive(options, userId)).resultCode).toBe("AUTO_POSTED");
    }
  }

  function postedCount(userId = "user-a") {
    return database.db
      .select()
      .from(transactions)
      .all()
      .filter((row) => row.userId === userId).length;
  }

  beforeEach(() => {
    sequence = 0;
    database = createDatabase(":memory:");
    migrate(database.db, { migrationsFolder: path.resolve(process.cwd(), "drizzle") });
    const now = "2026-07-01T00:00:00.000Z";
    for (const id of ["user-a", "user-b"]) {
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
      database.db
        .insert(categories)
        .values({
          id: `other-${id}`,
          userId: id,
          name: "Other",
          kind: "expense",
          icon: "Tags",
          color: "#777777",
          isSystem: true,
          sortOrder: 0,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }
    service = createNotificationCaptureService(database.db);
  });

  afterEach(() => database.sqlite.close());

  describe("amount limit", () => {
    it("posts a unique candidate at the limit and holds one a cent over it", async () => {
      service.updateSettings("user-a", { autoPostAlipay: true, autoPostMaxAmountMinor: 2_000 });
      expect(await receive({ amountMinor: 2_000 })).toMatchObject({
        reviewStatus: "completed",
        resultCode: "AUTO_POSTED",
      });
      expect(await receive({ amountMinor: 2_001 })).toMatchObject({
        reviewStatus: "reviewing",
        resultCode: null,
      });
      expect(postedCount()).toBe(1);
    });

    it("answers a later confirmation of an automatic posting with that posting", async () => {
      service.updateSettings("user-a", { autoPostAlipay: true });
      const posted = await receive();
      const transactionId = database.db.select().from(transactions).get()!.id;
      expect(service.get("user-a", posted.captureId)).toMatchObject({
        status: "completed",
        decision: "import",
        resultTransactionId: transactionId,
      });
      expect(service.confirm("user-a", posted.captureId, { decision: "skip" })).toMatchObject({
        status: "completed",
        outcome: { outcome: "posted", transactionId },
      });
      expect(postedCount()).toBe(1);
    });

    it("uses ¥500 as the default limit", async () => {
      service.updateSettings("user-a", { autoPostAlipay: true });
      expect((await receive({ amountMinor: 50_000 })).resultCode).toBe("AUTO_POSTED");
      expect((await receive({ amountMinor: 50_001 })).resultCode).toBeNull();
    });

    it("posts nothing automatically under a zero limit", async () => {
      service.updateSettings("user-a", { autoPostAlipay: true, autoPostMaxAmountMinor: 0 });
      expect(await receive({ amountMinor: 1 })).toMatchObject({ reviewStatus: "reviewing" });
      expect(postedCount()).toBe(0);
    });

    it("keeps the limits within what a user may set", () => {
      for (const field of ["autoPostMaxAmountMinor", "autoPostTrustedMaxAmountMinor"]) {
        expect(() => service.updateSettings("user-a", { [field]: 100_000_001 })).toThrow();
        expect(() => service.updateSettings("user-a", { [field]: 1.5 })).toThrow();
        expect(service.updateSettings("user-a", { [field]: 100_000_000 })).toMatchObject({
          [field]: 100_000_000,
        });
      }
      expect(() => service.updateSettings("user-a", { autoPostAlipay: "yes" })).toThrow();
      expect(() => service.updateSettings("user-a", { autoPostEverything: true })).toThrow();

      let refused: unknown;
      try {
        service.updateSettings("user-a", {});
      } catch (error) {
        refused = error;
      }
      expect(refused).toBeInstanceOf(ZodError);
      expect((refused as ZodError).issues.map((issue) => localizeServerMessage(issue.message, "zh"))).toEqual([
        "请至少修改一项设置",
      ]);
    });

    it("changes only the settings a request names", () => {
      service.updateSettings("user-a", { autoPostCmb: true, autoPostTrustedMaxAmountMinor: 80_000 });
      service.updateSettings("user-a", { autoPostWechat: true });
      expect(service.updateSettings("user-a", { autoPostPaymentPages: true })).toEqual({
        autoPostAlipay: false,
        autoPostWechat: true,
        autoPostCmb: true,
        autoPostPaymentPages: true,
        autoPostMaxAmountMinor: 50_000,
        autoPostTrustedMaxAmountMinor: 80_000,
      });
      expect(service.updateSettings("user-a", { autoPostCmb: false }).autoPostCmb).toBe(false);
      expect(service.getSettings("user-a").autoPostCmb).toBe(false);
    });
  });

  describe("platform authorization", () => {
    it.each(["alipay", "wechat", "cmb"] as const)(
      "posts %s notifications only under that platform's own switch",
      async (platform) => {
        const others = (["alipay", "wechat", "cmb"] as const).filter((other) => other !== platform);
        const field = { alipay: "autoPostAlipay", wechat: "autoPostWechat", cmb: "autoPostCmb" };
        service.updateSettings("user-a", {
          ...Object.fromEntries(others.map((other) => [field[other], true])),
          autoPostPaymentPages: true,
        });
        expect((await receive({ platform, merchantName: null })).resultCode).toBeNull();

        service.updateSettings("user-a", { [field[platform]]: true });
        expect((await receive({ platform, merchantName: null })).resultCode).toBe("AUTO_POSTED");
      },
    );

    it.each(["alipay", "wechat", "taobao", "pinduoduo", "jd", "pupu", "xianyu"] as const)(
      "posts %s payment pages only under the page switch",
      async (platform) => {
        service.updateSettings("user-a", { autoPostAlipay: true, autoPostWechat: true, autoPostCmb: true });
        expect((await receive({ platform, page: true, merchantName: null })).resultCode).toBeNull();

        service.updateSettings("user-a", { autoPostPaymentPages: true });
        expect((await receive({ platform, page: true, merchantName: null })).resultCode).toBe("AUTO_POSTED");
      },
    );

    it("never lets the page switch post notifications", async () => {
      service.updateSettings("user-a", { autoPostPaymentPages: true });
      for (const platform of ["alipay", "wechat", "cmb"] as const) {
        expect((await receive({ platform })).resultCode).toBeNull();
      }
      expect(postedCount()).toBe(0);
    });

    it("applies one user's authorization to that user alone", async () => {
      service.updateSettings("user-a", { autoPostAlipay: true });
      expect((await receive({}, "user-b")).resultCode).toBeNull();
      expect(postedCount("user-b")).toBe(0);
    });
  });

  it("leaves a capture whose posting fails reviewable and still posts the rest of the upload", async () => {
    service.updateSettings("user-a", { autoPostAlipay: true });
    database.sqlite.exec(
      "CREATE TRIGGER refuse_amount BEFORE INSERT ON transactions WHEN NEW.amount_minor = 1300 BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await service.ingest("user-a", {
        events: [event({ amountMinor: 1_300 }), event({ amountMinor: 1_400, merchantName: "Riverside Grocer" })],
      });
      expect(result.items).toEqual([
        expect.objectContaining({ status: "accepted", reviewStatus: "reviewing", resultCode: null }),
        expect.objectContaining({ status: "accepted", reviewStatus: "completed", resultCode: "AUTO_POSTED" }),
      ]);
      expect(database.db.select().from(transactions).all().map((row) => row.amountMinor)).toEqual([1_400]);
      expect(service.get("user-a", (result.items[0] as { captureId: string }).captureId)).toMatchObject({
        status: "reviewing",
        decision: "pending",
      });
      expect(logged.mock.calls).toEqual([[expect.any(String), "SqliteError"]]);
    } finally {
      logged.mockRestore();
    }
  });

  it("leaves a possible duplicate untouched for the user to review", async () => {
    service.updateSettings("user-a", { autoPostAlipay: true });
    await receive({ postedAt: "2026-07-01T09:00:00.000Z" });
    const held = await receive({ postedAt: "2026-07-01T09:02:00.000Z" });
    expect(held).toMatchObject({ reviewStatus: "reviewing", resultCode: null });
    expect(service.get("user-a", held.captureId)).toMatchObject({
      duplicateStatus: "possible_duplicate",
      decision: "pending",
      confirmationVersion: 1,
    });
    expect(postedCount()).toBe(1);
  });

  it("records a possible duplicate that an earlier capture of the same upload created", async () => {
    service.updateSettings("user-a", { autoPostAlipay: true });
    const { items } = await service.ingest("user-a", {
      events: [
        event({ postedAt: "2026-07-01T09:00:00.000Z" }),
        event({ postedAt: "2026-07-01T09:02:00.000Z" }),
      ],
    });
    const [first, second] = items;
    if (first?.status !== "accepted" || second?.status !== "accepted") {
      throw new Error(`Not accepted: ${JSON.stringify(items)}`);
    }
    expect(first.resultCode).toBe("AUTO_POSTED");
    expect(second).toMatchObject({ reviewStatus: "reviewing", resultCode: null });
    const held = service.get("user-a", second.captureId);
    expect(held).toMatchObject({
      duplicateStatus: "possible_duplicate",
      decision: "pending",
      confirmationVersion: 2,
    });
    expect(held.duplicateAssessmentDigest).toMatch(/^[0-9a-f]{64}$/u);
    expect(() =>
      service.confirmMany("user-a", {
        items: [{ id: held.id, version: held.confirmationVersion }],
      }),
    ).toThrow(expect.objectContaining({ code: "BATCH_REVIEW_REQUIRED" }));
    expect(postedCount()).toBe(1);
  });

  describe("while the upload waits on the model", () => {
    function serviceWithModel(duringCall: () => void) {
      return createNotificationCaptureService(database.db, {
        provider: {
          name: "openai-compatible",
          model: "stub-model",
          enabled: true,
          sendsDataToThirdParty: false,
          classifyBatch: async () => {
            duringCall();
            return [];
          },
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
      });
    }

    it("leaves a candidate the user edited for the user to confirm, even within the limit", async () => {
      service = serviceWithModel(() => {
        const pending = service.list("user-a", {}).items[0]!;
        service.edit("user-a", pending.id, {
          amountMinor: 1_800,
          merchantName: pending.merchantName,
          description: pending.description,
          categoryId: null,
          transactionTime: pending.transactionTime,
          paymentMethod: pending.paymentMethod,
        });
      });
      service.updateSettings("user-a", { autoPostAlipay: true, autoPostMaxAmountMinor: 2_000 });

      const held = await receive({ amountMinor: 1_500 });

      expect(held).toMatchObject({ reviewStatus: "reviewing", resultCode: null });
      expect(service.get("user-a", held.captureId)).toMatchObject({
        amountMinor: 1_800,
        status: "reviewing",
        decision: "pending",
        confirmationVersion: 2,
      });
      expect(postedCount()).toBe(0);
    });

    it("leaves a candidate the user already confirmed or skipped untouched when the model returns", async () => {
      service.updateSettings("user-a", { autoPostAlipay: true, autoPostMaxAmountMinor: 2_000 });
      const sibling = await receive({
        amountMinor: 3_000,
        postedAt: "2026-07-01T09:00:00.000Z",
      });

      service = serviceWithModel(() => {
        const pending = service
          .list("user-a", {})
          .items.find((item) => item.id !== sibling.captureId)!;
        service.confirm("user-a", pending.id, { decision: "skip" });
        service.confirm("user-a", sibling.captureId, { decision: "post" });
      });

      const skipped = await receive({
        amountMinor: 3_000,
        postedAt: "2026-07-01T09:02:00.000Z",
      });
      expect(skipped).toMatchObject({ reviewStatus: "completed", resultCode: "SKIPPED_BY_USER" });
      expect(service.get("user-a", skipped.captureId)).toMatchObject({
        status: "completed",
        decision: "skip",
        resultCode: "SKIPPED_BY_USER",
        confirmationVersion: 1,
      });

      service = serviceWithModel(() => {
        const pending = service.list("user-a", {}).items[0]!;
        service.confirm("user-a", pending.id, { decision: "post" });
      });
      const confirmed = await receive({ amountMinor: 1_600, postedAt: "2026-07-01T10:00:00.000Z" });
      expect(confirmed).toMatchObject({ reviewStatus: "completed", resultCode: "IMPORTED" });
      expect(service.get("user-a", confirmed.captureId)).toMatchObject({
        status: "completed",
        decision: "import",
        resultCode: "IMPORTED",
        confirmationVersion: 1,
      });
      expect(postedCount()).toBe(2);
    });

    it("holds an over-limit candidate whose matching transaction was voided", async () => {
      const original = event({ amountMinor: 9_000, merchantName: "Lantern Gift House" });
      const first = (await service.ingest("user-a", { events: [original] })).items[0] as { captureId: string };
      service.confirm("user-a", first.captureId, { decision: "post" });
      const posted = database.db.select().from(transactions).get()!;

      service = serviceWithModel(() => {
        createLedgerTransactionService(database.db).voidTransaction("user-a", {
          operationId: "void-during-model-call",
          targets: [{ transactionId: posted.id, expectedRevisionId: posted.currentRevisionId! }],
        });
      });
      service.updateSettings("user-a", { autoPostAlipay: true, autoPostMaxAmountMinor: 2_000 });

      const result = await service.ingest("user-a", {
        events: [{ ...original, idempotencyKey: nextKey() }, event({ amountMinor: 500, merchantName: "Quiet Corner" })],
      });

      expect(result.items[0]).toMatchObject({ reviewStatus: "reviewing", resultCode: null });
      expect(
        database.db.select().from(transactions).all().filter((row) => row.voidedAt === null).map((row) => row.amountMinor),
      ).toEqual([500]);
    });
  });

  describe("exact duplicates", () => {
    it("links an exact duplicate on an authorized platform, even above the amount limit", async () => {
      const first = event({ amountMinor: 9_000 });
      const original = (await service.ingest("user-a", { events: [first] })).items[0] as { captureId: string };
      service.confirm("user-a", original.captureId, { decision: "post" });
      const transactionId = database.db.select().from(transactions).get()!.id;

      service.updateSettings("user-a", { autoPostAlipay: true, autoPostMaxAmountMinor: 1_000 });
      const again = (await service.ingest("user-a", { events: [{ ...first, idempotencyKey: nextKey() }] }))
        .items[0] as { captureId: string; resultCode: string; reviewStatus: string };
      expect(again).toMatchObject({ reviewStatus: "completed", resultCode: "AUTO_SKIPPED_DUPLICATE" });
      expect(service.get("user-a", again.captureId)).toMatchObject({
        status: "completed",
        duplicateTransactionId: transactionId,
        resultTransactionId: null,
      });
      expect(postedCount()).toBe(1);

      expect(service.confirm("user-a", again.captureId, { decision: "post" })).toMatchObject({
        outcome: { outcome: "duplicate", transactionId },
      });
    });

    it("links a repeated payment page under the page switch", async () => {
      service.updateSettings("user-a", { autoPostPaymentPages: true });
      const page = event({ platform: "jd", page: true, merchantName: null });
      expect((await service.ingest("user-a", { events: [page] })).items[0]).toMatchObject({
        resultCode: "AUTO_POSTED",
      });
      expect((await service.ingest("user-a", { events: [{ ...page, idempotencyKey: nextKey() }] })).items[0]).toMatchObject({
        reviewStatus: "completed",
        resultCode: "AUTO_SKIPPED_DUPLICATE",
      });
      expect(postedCount()).toBe(1);
    });
  });

  describe("trusted merchants", () => {
    beforeEach(() => {
      service.updateSettings("user-a", {
        autoPostAlipay: true,
        autoPostMaxAmountMinor: 1_000,
        autoPostTrustedMaxAmountMinor: 8_000,
      });
    });

    it("trusts a merchant from its fifth unamended automatic posting, not its fourth", async () => {
      await autoPostTimes(4, { amountMinor: 500 });
      expect(await receive({ amountMinor: 8_000 })).toMatchObject({ reviewStatus: "reviewing" });

      await autoPostTimes(1, { amountMinor: 500 });
      expect(await receive({ amountMinor: 8_000 })).toMatchObject({ resultCode: "AUTO_POSTED" });
      expect(await receive({ amountMinor: 8_001 })).toMatchObject({ reviewStatus: "reviewing" });
    });

    it("respects a trusted limit set below the standard one", async () => {
      await autoPostTimes(5, { amountMinor: 500 });
      service.updateSettings("user-a", { autoPostTrustedMaxAmountMinor: 500 });
      expect((await receive({ amountMinor: 600 })).reviewStatus).toBe("reviewing");
      expect((await receive({ merchantName: "Another shop", amountMinor: 600 })).resultCode).toBe("AUTO_POSTED");
    });

    it("counts the merchant by its normalized name", async () => {
      await autoPostTimes(5, { amountMinor: 500, merchantName: "HILLTOP  Bakery!" });
      expect((await receive({ amountMinor: 8_000, merchantName: "hilltop bakery" })).resultCode).toBe(
        "AUTO_POSTED",
      );
    });

    it("trusts neither other merchants nor merchantless payments", async () => {
      await autoPostTimes(5, { amountMinor: 500, merchantName: "Riverside Grocer" });
      await autoPostTimes(5, { amountMinor: 500, merchantName: null });
      expect((await receive({ amountMinor: 8_000 })).resultCode).toBeNull();
      expect((await receive({ amountMinor: 8_000, merchantName: null })).resultCode).toBeNull();
    });

    it("counts automatic postings only, and only the user's own", async () => {
      for (let index = 0; index < 5; index += 1) {
        const held = await receive({ amountMinor: 2_000 });
        service.confirm("user-a", held.captureId, { decision: "post" });
      }
      service.updateSettings("user-b", { autoPostAlipay: true, autoPostMaxAmountMinor: 1_000 });
      await autoPostTimes(5, { amountMinor: 500 }, "user-b");

      expect((await receive({ amountMinor: 8_000 })).resultCode).toBeNull();
    });
  });
});
