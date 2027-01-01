import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

import { categories, notificationCaptures, transactions } from "@/db/schema";
import { createLedgerTransactionService } from "@/services/ledger-transaction";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import { createNotificationCaptureService } from "@/services/notification-capture-service";
import { createNotificationCaptureConfirmation } from "@/services/notification-capture-service/confirmation";
import { NotificationCaptureServiceError } from "@/services/notification-capture-service/error";
import { createTestDatabase, insertCategory, insertUser, type TestDatabase } from "@/test/database";

type Service = ReturnType<typeof createNotificationCaptureService>;

describe("reviewing notification capture candidates", () => {
  let database: TestDatabase;
  let service: Service;

  function key(seed: string) {
    return seed.repeat(64).slice(0, 64);
  }

  function event(overrides: Record<string, unknown> = {}) {
    const { amountMinor, merchantName, ...rest } = overrides;
    return {
      idempotencyKey: key("a"),
      platform: "alipay",
      sourcePackage: "com.eg.android.AlipayGphone",
      postedAt: "2026-07-27T04:30:00.000Z",
      parserId: "alipay_payment_page_v1",
      parserVersion: 1,
      evidenceDigest: key("b"),
      confidenceBasisPoints: 9_500,
      facts: {
        amountMinor: amountMinor ?? 1_880,
        merchantName: merchantName === undefined ? "Hilltop Bakery" : merchantName,
      },
      ...rest,
    };
  }

  async function capture(overrides: Record<string, unknown> = {}, userId = "user-a") {
    const item = (await service.ingest(userId, { events: [event(overrides)] })).items[0]!;
    if (!("captureId" in item)) throw new Error(`Capture was not accepted: ${JSON.stringify(item)}`);
    return item.captureId;
  }

  function editInput(overrides: Record<string, unknown> = {}) {
    return {
      amountMinor: 1_880,
      merchantName: "Hilltop Bakery",
      description: "Alipay payment notification",
      categoryId: null,
      transactionTime: "2026-07-27T04:30:00.000Z",
      paymentMethod: "Alipay",
      ...overrides,
    };
  }

  function postedCount() {
    return database.db.select().from(transactions).all().length;
  }

  function errorCode(action: () => unknown) {
    try {
      action();
    } catch (error) {
      expect(error).toBeInstanceOf(NotificationCaptureServiceError);
      const { code, status, message } = error as NotificationCaptureServiceError;
      return { code, status, message: localizeServerMessage(message, "zh") };
    }
    throw new Error("Expected the action to throw");
  }

  function validationMessages(action: () => unknown) {
    try {
      action();
    } catch (error) {
      expect(error).toBeInstanceOf(ZodError);
      return (error as ZodError).issues.map((issue) => localizeServerMessage(issue.message, "zh"));
    }
    throw new Error("Expected the action to throw");
  }

  beforeEach(() => {
    database = createTestDatabase();
    for (const id of ["user-a", "user-b"]) insertUser(database.db, { id });
    insertCategory(database.db, { id: "other-a", userId: "user-a", name: "Other", kind: "expense", isSystem: true });
    insertCategory(database.db, { id: "treats-a", userId: "user-a", name: "Treats", kind: "expense", isSystem: true, sortOrder: 1 });
    insertCategory(database.db, { id: "food-a", userId: "user-a", name: "Food", kind: "expense", isSystem: true, sortOrder: 2 });
    insertCategory(database.db, { id: "other-b", userId: "user-b", name: "Other", kind: "expense", isSystem: true, sortOrder: 3 });
    service = createNotificationCaptureService(database.db);
  });

  afterEach(() => {
    vi.useRealTimers();
    database.sqlite.close();
  });

  describe("receiving events", () => {
    it("rejects a malformed event by its idempotency key without blocking the rest of the upload", async () => {
      const result = await service.ingest("user-a", {
        events: [
          { ...event(), facts: { amountMinor: 0, merchantName: null } },
          { ...event({ idempotencyKey: 42 }) },
          null,
          event({ idempotencyKey: key("c") }),
        ],
      });
      expect(result.items).toEqual([
        { idempotencyKey: key("a"), status: "rejected", code: "INVALID_EVENT" },
        { idempotencyKey: null, status: "rejected", code: "INVALID_EVENT" },
        { idempotencyKey: null, status: "rejected", code: "INVALID_EVENT" },
        expect.objectContaining({ idempotencyKey: key("c"), status: "accepted" }),
      ]);
      expect(database.db.select().from(notificationCaptures).all()).toHaveLength(1);
    });

    it.each([
      ["an uppercase idempotency key", { idempotencyKey: "A".repeat(64) }],
      ["a short idempotency key", { idempotencyKey: "a".repeat(63) }],
      ["an idempotency key with a leading extra character", { idempotencyKey: `x${"a".repeat(64)}` }],
      ["an idempotency key with a trailing extra character", { idempotencyKey: `${"a".repeat(64)}x` }],
      ["a malformed evidence digest", { evidenceDigest: "z".repeat(64) }],
      ["an uppercase evidence digest", { evidenceDigest: "B".repeat(64) }],
      ["a short evidence digest", { evidenceDigest: "b".repeat(63) }],
      ["an evidence digest with a leading extra character", { evidenceDigest: `x${"b".repeat(64)}` }],
      ["an evidence digest with a trailing extra character", { evidenceDigest: `${"b".repeat(64)}x` }],
      ["a zero parser version", { parserVersion: 0 }],
      ["a fractional amount", { amountMinor: 18.8 }],
      ["a confidence above certainty", { confidenceBasisPoints: 10_001 }],
      ["a negative confidence", { confidenceBasisPoints: -1 }],
      ["a posting time without an offset", { postedAt: "2026-07-27T04:30:00" }],
      ["an unknown platform", { platform: "paypal" }],
      ["an empty parser id", { parserId: "  " }],
      ["a merchant longer than 120 characters", { merchantName: "m".repeat(121) }],
    ])("rejects %s", async (_label, overrides) => {
      const result = await service.ingest("user-a", { events: [event(overrides)] });
      expect(result.items[0]).toMatchObject({ status: "rejected", code: "INVALID_EVENT" });
    });

    it("accepts the edges of the event grammar", async () => {
      const result = await service.ingest("user-a", {
        events: [
          event({ amountMinor: 1, confidenceBasisPoints: 0, merchantName: ` ${"m".repeat(120)} ` }),
          event({
            idempotencyKey: key("c"),
            sourcePackage: " com.eg.android.AlipayGphone ",
            parserId: " alipay_payment_page_v1 ",
            confidenceBasisPoints: 10_000,
            postedAt: "2026-07-27T12:30:00+08:00",
            merchantName: "   ",
          }),
        ],
      });
      expect(result.items.map((item) => item.status)).toEqual(["accepted", "accepted"]);
      const [first, second] = result.items as Array<{ captureId: string }>;
      expect(service.get("user-a", first!.captureId)).toMatchObject({
        amountMinor: 1,
        confidenceBasisPoints: 0,
        merchantName: "m".repeat(120),
      });
      expect(service.get("user-a", second!.captureId)).toMatchObject({
        sourcePackage: "com.eg.android.AlipayGphone",
        parserId: "alipay_payment_page_v1",
        merchantName: null,
        transactionTime: "2026-07-27T04:30:00.000Z",
        notificationPostedAt: "2026-07-27T04:30:00.000Z",
        confidenceBasisPoints: 10_000,
      });
    });

    it("takes between one and twenty events per upload", async () => {
      await expect(service.ingest("user-a", { events: [] })).rejects.toThrow();
      const tooMany = Array.from({ length: 21 }, (_, index) =>
        event({ idempotencyKey: index.toString(16).padStart(64, "0") }),
      );
      await expect(service.ingest("user-a", { events: tooMany })).rejects.toThrow();
      expect(database.db.select().from(notificationCaptures).all()).toHaveLength(0);

      const twenty = await service.ingest("user-a", { events: tooMany.slice(0, 20) });
      expect(twenty.items).toHaveLength(20);
    });

    const shippedParsers = [
      ["alipay", "com.eg.android.AlipayGphone", "alipay_payment_page_v1", 1],
      ["alipay", "com.eg.android.AlipayGphone", "alipay_payment_page_ocr_v1", 1],
      ["wechat", "com.tencent.mm", "wechat_payment_page_v1", 1],
      ["wechat", "com.tencent.mm", "wechat_payment_page_ocr_v1", 1],
      ["cmb", "cmb.pb", "cmb_payment_page_v1", 1],
      ["taobao", "com.taobao.taobao", "taobao_payment_page_v1", 1],
      ["taobao", "com.taobao.taobao", "taobao_payment_page_ocr_v1", 1],
      ["pinduoduo", "com.xunmeng.pinduoduo", "pinduoduo_payment_page_v1", 1],
      ["jd", "com.jingdong.app.mall", "jd_payment_page_v1", 1],
      ["pupu", "com.pupumall.customer", "pupu_payment_page_v1", 1],
      ["xianyu", "com.taobao.idlefish", "xianyu_payment_page_v1", 1],
      ["xianyu", "com.taobao.idlefish", "xianyu_payment_page_ocr_v1", 1],
    ] as const;

    it.each(shippedParsers)(
      "accepts %s captures from %s parsed by %s version %i",
      async (platform, sourcePackage, parserId, parserVersion) => {
        const accepted = await service.ingest("user-a", {
          events: [event({ platform, sourcePackage, parserId, parserVersion })],
        });
        expect(accepted.items[0]).toMatchObject({ status: "accepted" });
        const captureId = (accepted.items[0] as { captureId: string }).captureId;
        expect(service.get("user-a", captureId)).toMatchObject({ platform, sourcePackage, parserId, captureMethod: "payment_page" });

        const rejected = await service.ingest("user-a", {
          events: [
            event({ idempotencyKey: key("c"), platform, sourcePackage, parserId, parserVersion: parserVersion + 1 }),
            event({
              idempotencyKey: key("d"),
              platform: platform === "cmb" ? "wechat" : "cmb",
              sourcePackage: platform === "cmb" ? "com.tencent.mm" : "cmb.pb",
              parserId,
              parserVersion,
            }),
            event({ idempotencyKey: key("e"), platform, sourcePackage: `${sourcePackage}.clone`, parserId, parserVersion }),
          ],
        });
        expect(rejected.items).toEqual([
          { idempotencyKey: key("c"), status: "rejected", code: "UNSUPPORTED_PARSER" },
          { idempotencyKey: key("d"), status: "rejected", code: "UNSUPPORTED_PARSER" },
          { idempotencyKey: key("e"), status: "rejected", code: "SOURCE_PACKAGE_MISMATCH" },
        ]);
      },
    );

    it.each([
      ["alipay", "com.eg.android.AlipayGphone", "alipay-payment-success", 1],
      ["alipay", "com.eg.android.AlipayGphone", "alipay_success_v1", 1],
      ["alipay", "com.eg.android.AlipayGphone", "alipay_expense_reminder_v1", 1],
      ["alipay", "com.eg.android.AlipayGphone", "alipay_success_v2", 2],
      ["alipay", "com.eg.android.AlipayGphone", "alipay_expense_reminder_v2", 2],
      ["wechat", "com.tencent.mm", "wechat-payment-success", 1],
      ["wechat", "com.tencent.mm", "wechat_success_v1", 1],
      ["cmb", "cmb.pb", "cmb_debit_v1", 1],
    ])("no longer accepts %s notifications from %s parsed by %s", async (platform, sourcePackage, parserId, parserVersion) => {
      const result = await service.ingest("user-a", {
        events: [event({ platform, sourcePackage, parserId, parserVersion })],
      });
      expect(result.items).toEqual([{ idempotencyKey: key("a"), status: "rejected", code: "UNSUPPORTED_PARSER" }]);
      expect(database.db.select().from(notificationCaptures).all()).toHaveLength(0);
    });

    it("names each platform's payment method and success page in Chinese", async () => {
      const pages = [
        ["alipay", "com.eg.android.AlipayGphone", "支付宝"],
        ["wechat", "com.tencent.mm", "微信"],
        ["taobao", "com.taobao.taobao", "淘宝"],
        ["pinduoduo", "com.xunmeng.pinduoduo", "拼多多"],
        ["jd", "com.jingdong.app.mall", "京东"],
        ["pupu", "com.pupumall.customer", "朴朴"],
        ["xianyu", "com.taobao.idlefish", "闲鱼"],
      ] as const;
      const result = await service.ingest(
        "user-a",
        {
          events: [
            ...pages.map(([platform, sourcePackage], index) =>
              event({
                idempotencyKey: key(String(index)),
                platform,
                sourcePackage,
                parserId: `${platform}_payment_page_v1`,
                amountMinor: 100 + index,
              }),
            ),
            event({ idempotencyKey: key("c"), platform: "cmb", sourcePackage: "cmb.pb", parserId: "cmb_payment_page_v1" }),
          ],
        },
        "zh",
      );
      const named = result.items.map((item) => {
        const { paymentMethod, description } = service.get("user-a", (item as { captureId: string }).captureId);
        return [paymentMethod, description];
      });
      expect(named).toEqual([
        ...pages.map(([, , label]) => [label, `${label}支付成功页`]),
        ["招商银行", "招商银行转账"],
      ]);
    });

    it("keeps each user's idempotency keys apart", async () => {
      const mine = await capture({}, "user-a");
      const theirs = await service.ingest("user-b", { events: [event()] });
      expect(theirs.items[0]).toMatchObject({ status: "accepted" });
      expect((theirs.items[0] as { captureId: string }).captureId).not.toBe(mine);
      expect(service.get("user-b", (theirs.items[0] as { captureId: string }).captureId)).toMatchObject({
        categoryId: "other-b",
      });
    });

    it("tells a replayed upload which capture it already holds and where its review stands", async () => {
      const captureId = await capture();
      service.confirm("user-a", captureId, { decision: "skip" });
      const replay = await service.ingest("user-a", {
        events: [event({ postedAt: "2026-07-27T04:31:00.000Z", amountMinor: 999 })],
      });
      expect(replay.items).toEqual([
        {
          idempotencyKey: key("a"),
          status: "already_accepted",
          captureId,
          reviewStatus: "completed",
          confirmationVersion: 1,
          resultCode: "SKIPPED_BY_USER",
        },
      ]);
      expect(service.get("user-a", captureId).amountMinor).toBe(1_880);
    });

    it("answers a fresh capture with its review status and no result yet", async () => {
      const result = await service.ingest("user-a", { events: [event()] });
      expect(result.items).toEqual([
        {
          idempotencyKey: key("a"),
          status: "accepted",
          captureId: expect.any(String),
          reviewStatus: "reviewing",
          confirmationVersion: 1,
          review: { amountMinor: 1_880, merchantName: "Hilltop Bakery" },
          resultCode: null,
        },
      ]);
    });

    it("stages a candidate as a pending expense in CNY with its evidence", async () => {
      const captureId = await capture({ confidenceBasisPoints: 8_100 });
      expect(service.get("user-a", captureId)).toMatchObject({
        type: "expense",
        currency: "CNY",
        amountMinor: 1_880,
        parserId: "alipay_payment_page_v1",
        parserVersion: 1,
        confidenceBasisPoints: 8_100,
        captureMethod: "payment_page",
        decision: "pending",
        status: "reviewing",
        duplicateStatus: "unique",
        duplicateTransactionId: null,
        duplicateAssessmentDigest: null,
        warnings: [],
        validationErrors: [],
        resultTransactionId: null,
        resultCode: null,
        orderDetails: null,
        completedAt: null,
        confirmationVersion: 1,
      });
      expect(
        database.db.select().from(notificationCaptures).get()?.evidenceDigest,
      ).toBe(key("b"));
    });
  });

  describe("listing", () => {
    async function seedAt(time: string, overrides: Record<string, unknown>, userId = "user-a") {
      vi.setSystemTime(new Date(time));
      return capture(overrides, userId);
    }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
    });

    it("shows pending candidates newest first and counts pending work for the user alone", async () => {
      const older = await seedAt("2026-07-27T05:00:00.000Z", { idempotencyKey: key("1"), amountMinor: 100 });
      const newer = await seedAt("2026-07-27T06:00:00.000Z", { idempotencyKey: key("2"), amountMinor: 200 });
      const done = await seedAt("2026-07-27T07:00:00.000Z", { idempotencyKey: key("3"), amountMinor: 300 });
      service.confirm("user-a", done, { decision: "skip" });
      await seedAt("2026-07-27T08:00:00.000Z", { idempotencyKey: key("4") }, "user-b");

      const pending = service.list("user-a", {});
      expect(pending.items.map((item) => item.id)).toEqual([newer, older]);
      expect(pending.pagination).toEqual({ page: 1, limit: 20, total: 2, totalPages: 1 });
      expect(pending.pendingCount).toBe(2);

      const completed = service.list("user-a", { status: "completed" });
      expect(completed.items.map((item) => item.id)).toEqual([done]);
      expect(completed.pagination.total).toBe(1);
      expect(completed.pendingCount).toBe(2);

      const all = service.list("user-a", { status: "all" });
      expect(all.items.map((item) => item.id)).toEqual([done, newer, older]);
      expect(all.pendingCount).toBe(2);
    });

    it("counts pending work and matches each page row to the correct existing transaction", async () => {
      const original = await capture();
      service.confirm("user-a", original, { decision: "post" });
      const exact = await capture({ idempotencyKey: key("b") });
      const possible = await capture({ idempotencyKey: key("c"), postedAt: "2026-07-27T04:30:15.000Z" });
      const unique = await capture({ idempotencyKey: key("d"), amountMinor: 9200 });
      const page = service.list("user-a", { status: "all" });
      expect(service.pendingCount("user-a")).toBe(3);
      expect(service.pendingCount("user-b")).toBe(0);
      expect(page.items.map(({ id, duplicateStatus }) => [id, duplicateStatus])).toEqual(
        expect.arrayContaining([[exact, "duplicate"], [possible, "possible_duplicate"], [unique, "unique"]]),
      );
      const match = page.items.find((item) => item.id === possible)!;
      expect(service.confirm("user-a", possible, {
        decision: "post", version: match.confirmationVersion,
        assessmentDigest: match.duplicateAssessmentDigest,
      })).toMatchObject({ outcome: { outcome: "posted" } });
    });

    it("pages through candidates", async () => {
      const ids = [];
      for (let index = 0; index < 5; index += 1) {
        ids.push(
          await seedAt(`2026-07-27T0${index}:00:00.000Z`, {
            idempotencyKey: key(String(index)),
            amountMinor: 100 + index,
          }),
        );
      }
      const newestFirst = ids.reverse();

      const second = service.list("user-a", { page: "2", limit: "2" });
      expect(second.items.map((item) => item.id)).toEqual(newestFirst.slice(2, 4));
      expect(second.pagination).toEqual({ page: 2, limit: 2, total: 5, totalPages: 3 });

      const last = service.list("user-a", { page: 3, limit: 2 });
      expect(last.items.map((item) => item.id)).toEqual(newestFirst.slice(4));

      expect(() => service.list("user-a", { limit: 101 })).toThrow();
      expect(() => service.list("user-a", { page: 0 })).toThrow();
    });

    it("reports one page when there is nothing to review", () => {
      expect(service.list("user-a", {})).toEqual({
        items: [],
        pagination: { page: 1, limit: 20, total: 0, totalPages: 1 },
        pendingCount: 0,
      });
    });

    it("rechecks pending candidates against the ledger but leaves completed ones as decided", async () => {
      const posted = await seedAt("2026-07-27T04:00:00.000Z", {});
      const pending = await seedAt("2026-07-27T04:00:01.000Z", { idempotencyKey: key("c") });
      expect(service.get("user-a", pending).duplicateStatus).toBe("unique");

      service.confirm("user-a", posted, { decision: "post" });
      const transactionId = database.db.select().from(transactions).get()!.id;

      const [completed, reviewing] = [
        service.list("user-a", { status: "completed" }).items[0]!,
        service.list("user-a", {}).items[0]!,
      ];
      expect(reviewing).toMatchObject({
        id: pending,
        duplicateStatus: "duplicate",
        duplicateTransactionId: transactionId,
      });
      expect(reviewing.warnings).toHaveLength(1);
      expect(completed).toMatchObject({
        id: posted,
        duplicateStatus: "unique",
        duplicateTransactionId: null,
        resultTransactionId: transactionId,
        warnings: [],
      });
    });
  });

  describe("editing", () => {
    it("records the user's facts and category, and asks for a fresh confirmation", async () => {
      const captureId = await capture();
      const edited = service.edit(
        "user-a",
        captureId,
        editInput({
          amountMinor: 2_450,
          merchantName: "  Riverside Grocer ",
          description: "Weekly shop",
          categoryId: "treats-a",
          transactionTime: "2026-07-27T13:00:00+08:00",
          paymentMethod: "Credit card",
        }),
      );
      expect(edited).toMatchObject({
        amountMinor: 2_450,
        merchantName: "Riverside Grocer",
        description: "Weekly shop",
        categoryId: "treats-a",
        transactionTime: "2026-07-27T05:00:00.000Z",
        paymentMethod: "Credit card",
        currency: "CNY",
        type: "expense",
        fieldOrigins: {
          merchantName: "manual_edit",
          description: "manual_edit",
          paymentMethod: "manual_edit",
          categoryId: "manual_edit",
        },
        decision: "pending",
        status: "reviewing",
        confirmationVersion: 2,
      });

      service.confirm("user-a", captureId, { decision: "post", version: edited.confirmationVersion });
      expect(database.db.select().from(transactions).get()).toMatchObject({
        amountMinor: 2_450,
        merchantName: "Riverside Grocer",
        categoryId: "treats-a",
        transactionTime: "2026-07-27T05:00:00.000Z",
      });
    });

    it("blanks optional text the user cleared", async () => {
      const captureId = await capture();
      expect(
        service.edit("user-a", captureId, editInput({ merchantName: " ", description: "", paymentMethod: null })),
      ).toMatchObject({ merchantName: null, description: null, paymentMethod: null });
    });

    it("reassesses duplicates after an edit", async () => {
      const first = await capture();
      service.confirm("user-a", first, { decision: "post" });
      const second = await capture({ idempotencyKey: key("c"), amountMinor: 900 });
      expect(service.get("user-a", second).duplicateStatus).toBe("unique");

      const edited = service.edit("user-a", second, editInput({ amountMinor: 1_880 }));
      expect(edited).toMatchObject({ duplicateStatus: "duplicate" });
      expect(edited.duplicateTransactionId).toBe(database.db.select().from(transactions).get()!.id);
    });

    it("refuses to edit a completed, unknown or foreign candidate", async () => {
      const captureId = await capture();
      expect(errorCode(() => service.edit("user-b", captureId, editInput()))).toEqual({
        code: "NOTIFICATION_CAPTURE_NOT_FOUND",
        status: 404,
        message: "通知候选不存在",
      });
      expect(errorCode(() => service.edit("user-a", "missing", editInput()))).toEqual({
        code: "NOTIFICATION_CAPTURE_NOT_FOUND",
        status: 404,
        message: "通知候选不存在",
      });

      service.confirm("user-a", captureId, { decision: "skip" });
      expect(errorCode(() => service.edit("user-a", captureId, editInput({ amountMinor: 1 })))).toEqual({
        code: "NOTIFICATION_CAPTURE_NOT_EDITABLE",
        status: 409,
        message: "已完成的通知候选不能再编辑",
      });
      expect(service.get("user-a", captureId).amountMinor).toBe(1_880);
    });

    it("rejects edits outside the candidate grammar", async () => {
      const captureId = await capture();
      for (const invalid of [
        editInput({ amountMinor: 0 }),
        editInput({ merchantName: "m".repeat(121) }),
        editInput({ description: "d".repeat(241) }),
        editInput({ paymentMethod: "p".repeat(81) }),
        editInput({ transactionTime: "2026-07-27" }),
      ]) {
        expect(() => service.edit("user-a", captureId, invalid)).toThrow();
      }
      expect(service.get("user-a", captureId).confirmationVersion).toBe(1);
      expect(
        service.edit(
          "user-a",
          captureId,
          editInput({ merchantName: "m".repeat(120), description: "d".repeat(240), paymentMethod: "p".repeat(80) }),
        ).confirmationVersion,
      ).toBe(2);
    });
  });

  describe("confirming one candidate", () => {
    it("rejects stale edits, confirmations and quick actions before changing any facts", async () => {
      const id = await capture();
      const { confirmationVersion: version } = service.get("user-a", id);
      const updated = service.edit("user-a", id, editInput({ version, amountMinor: 3400 }));
      for (const act of [
        () => service.edit("user-a", id, editInput({ version })),
        () => service.confirm("user-a", id, { decision: "post", version }),
        () => service.confirm("user-a", id, { decision: "skip", version }),
        () => service.quickConfirm("user-a", id, { version }),
      ]) {
        expect(errorCode(act)).toMatchObject({ code: "CAPTURE_CHANGED", status: 409 });
      }
      expect(service.get("user-a", id)).toEqual(updated);
      expect(postedCount()).toBe(0);
      const command = { decision: "post", version: updated.confirmationVersion };
      service.confirm("user-a", id, command);
      expect(service.confirm("user-a", id, command)).toMatchObject({ outcome: { outcome: "posted" } });
      expect(postedCount()).toBe(1);
    });

    it("never converts a link into a posting after its matched transaction is voided", async () => {
      service.confirm("user-a", await capture(), { decision: "post" });
      const tx = database.db.select().from(transactions).get()!;
      const id = await capture({ idempotencyKey: key("c") });
      const item = service.list("user-a", {}).items[0]!;
      expect(item.duplicateStatus).toBe("duplicate");
      createLedgerTransactionService(database.db).voidTransaction("user-a", {
        operationId: "void-before-link",
        targets: [{ transactionId: tx.id, expectedRevisionId: tx.currentRevisionId! }],
      });
      expect(errorCode(() => service.confirm("user-a", id, {
        decision: "post", version: item.confirmationVersion, linkTransactionId: item.duplicateTransactionId,
      }))).toMatchObject({ code: "CAPTURE_CHANGED", status: 409 });
      expect(errorCode(() => service.confirm("user-a", id, { decision: "post" })))
        .toMatchObject({ code: "CAPTURE_CHANGED", status: 409 });
      expect(service.get("user-a", id).status).toBe("reviewing");
      expect(postedCount()).toBe(1);
    });

    it("keeps the manually chosen category on a quick confirmation", async () => {
      const id = await capture();
      const edited = service.edit("user-a", id, editInput({ categoryId: "treats-a" }));
      expect(service.quickConfirm("user-a", id, { version: edited.confirmationVersion })).toMatchObject({
        capture: { categoryId: "treats-a", fieldOrigins: { categoryId: "manual_edit" } },
      });
    });

    it("skips a candidate without posting and answers a repeat with the same outcome", async () => {
      const captureId = await capture();
      const skipped = service.confirm("user-a", captureId, { decision: "skip" });
      expect(skipped).toMatchObject({
        status: "completed",
        capture: { status: "completed", decision: "skip", resultCode: "SKIPPED_BY_USER", resultTransactionId: null },
        outcome: { sourceItemRef: captureId, outcome: "skipped", transactionId: null },
      });
      expect(skipped.capture.completedAt).not.toBeNull();
      expect(postedCount()).toBe(0);

      const again = service.confirm("user-a", captureId, { decision: "post" });
      expect(again).toMatchObject({
        status: "completed",
        outcome: { sourceItemRef: captureId, outcome: "skipped", transactionId: null, revisionId: null },
      });
      expect(postedCount()).toBe(0);
    });

    it("answers a repeated confirmation of a posted candidate with its transaction", async () => {
      const captureId = await capture();
      const posted = service.confirm("user-a", captureId, { decision: "post" });
      expect(posted).toMatchObject({
        status: "completed",
        capture: { decision: "import", resultCode: "IMPORTED" },
        outcome: { outcome: "posted" },
      });
      const transactionId = database.db.select().from(transactions).get()!.id;
      expect(posted.capture.resultTransactionId).toBe(transactionId);

      expect(service.confirm("user-a", captureId, { decision: "skip" })).toMatchObject({
        status: "completed",
        outcome: { sourceItemRef: captureId, outcome: "posted", transactionId, revisionId: null },
      });
      expect(service.quickConfirm("user-a", captureId, {})).toMatchObject({
        outcome: { outcome: "posted", transactionId },
      });
      expect(postedCount()).toBe(1);
    });

    it("records the exact duplicate a confirmation discovers after staging", async () => {
      const first = await capture();
      const second = await capture({ idempotencyKey: key("c") });
      expect(service.get("user-a", second)).toMatchObject({ duplicateStatus: "unique", duplicateTransactionId: null });
      service.confirm("user-a", first, { decision: "post" });
      const transactionId = database.db.select().from(transactions).get()!.id;

      expect(service.confirm("user-a", second, { decision: "post" })).toMatchObject({
        status: "completed",
        outcome: { outcome: "duplicate", transactionId },
      });
      expect(service.get("user-a", second)).toMatchObject({
        status: "completed",
        decision: "skip",
        duplicateStatus: "duplicate",
        duplicateTransactionId: transactionId,
        resultTransactionId: null,
        resultCode: "SKIPPED_DUPLICATE",
      });
      expect(postedCount()).toBe(1);
    });

    it("replays the ledger duplicate even when the preliminary match was unique", async () => {
      const first = await capture();
      const second = await capture({ idempotencyKey: key("c") });
      service.confirm("user-a", first, { decision: "post" });
      const transactionId = database.db.select().from(transactions).get()!.id;
      const stale = createNotificationCaptureConfirmation(database.db, () => ({
        status: "unique", transactionId: null, reason: null, reasonCode: null,
        algorithmVersion: 5, fingerprint: "stale",
      }));

      expect(stale.confirm("user-a", second, { decision: "post" })).toMatchObject({
        outcome: { outcome: "duplicate", transactionId },
      });
      expect(service.confirm("user-a", second, { decision: "post" })).toMatchObject({
        capture: { duplicateStatus: "duplicate", duplicateTransactionId: transactionId },
        outcome: { outcome: "duplicate", transactionId },
      });
      expect(postedCount()).toBe(1);
    });

    it("links an exact duplicate to the posted transaction instead of posting it again", async () => {
      const first = await capture();
      service.confirm("user-a", first, { decision: "post" });
      const transactionId = database.db.select().from(transactions).get()!.id;
      const duplicate = await capture({ idempotencyKey: key("c") });

      const linked = service.confirm("user-a", duplicate, { decision: "post" });
      expect(linked).toMatchObject({
        status: "completed",
        capture: {
          status: "completed",
          decision: "skip",
          duplicateStatus: "duplicate",
          duplicateTransactionId: transactionId,
          resultTransactionId: null,
          resultCode: "SKIPPED_DUPLICATE",
        },
        outcome: { outcome: "duplicate", transactionId },
      });
      expect(service.confirm("user-a", duplicate, { decision: "post" })).toMatchObject({
        outcome: { outcome: "duplicate", transactionId },
      });
      expect(postedCount()).toBe(1);
    });

    it("records the possible duplicate override reviewed after another device posted", async () => {
      const first = await capture();
      const second = await capture({ idempotencyKey: key("c"), postedAt: "2026-07-27T04:33:00.000Z" });
      expect(service.get("user-a", second).duplicateStatus).toBe("unique");
      service.confirm("user-a", first, { decision: "post" });
      const reviewed = service.list("user-a", {}).items[0]!;
      expect(reviewed.duplicateStatus).toBe("possible_duplicate");

      service.confirm("user-a", second, {
        decision: "post",
        version: reviewed.confirmationVersion,
        assessmentDigest: reviewed.duplicateAssessmentDigest,
      });
      expect(service.get("user-a", second)).toMatchObject({
        resultCode: "IMPORTED",
        decision: "import_anyway",
        duplicateStatus: "possible_duplicate",
        duplicateTransactionId: reviewed.duplicateTransactionId,
        duplicateAssessmentDigest: reviewed.duplicateAssessmentDigest,
        warnings: reviewed.warnings,
      });
      expect(postedCount()).toBe(2);
    });

    it("binds posting a possible duplicate to the assessment the user saw", async () => {
      const first = await capture();
      service.confirm("user-a", first, { decision: "post" });
      const transactionId = database.db.select().from(transactions).get()!.id;
      const possible = await capture({ idempotencyKey: key("c"), postedAt: "2026-07-27T04:33:00.000Z" });
      const staged = service.get("user-a", possible);
      expect(staged).toMatchObject({ duplicateStatus: "possible_duplicate", duplicateTransactionId: transactionId });
      expect(staged.duplicateAssessmentDigest).toEqual(expect.any(String));
      expect(staged.warnings).toHaveLength(1);

      const stale = service.confirm("user-a", possible, { decision: "post", assessmentDigest: "stale" });
      expect(stale).toMatchObject({
        status: "needs_review",
        capture: {
          status: "reviewing",
          decision: "pending",
          duplicateStatus: "possible_duplicate",
          duplicateTransactionId: transactionId,
          duplicateAssessmentDigest: staged.duplicateAssessmentDigest,
          confirmationVersion: 2,
        },
      });
      expect(postedCount()).toBe(1);

      const posted = service.confirm("user-a", possible, {
        version: stale.capture.confirmationVersion,
        decision: "post",
        assessmentDigest: staged.duplicateAssessmentDigest,
      });
      expect(posted).toMatchObject({
        status: "completed",
        capture: { decision: "import_anyway", resultCode: "IMPORTED", duplicateStatus: "possible_duplicate" },
        outcome: { outcome: "posted" },
      });
      expect(postedCount()).toBe(2);
    });

    it("records the possible duplicate a confirmation discovers, so the user can review it", async () => {
      const first = await capture();
      const second = await capture({ idempotencyKey: key("c"), postedAt: "2026-07-27T04:33:00.000Z" });
      expect(service.get("user-a", second)).toMatchObject({
        duplicateStatus: "unique",
        duplicateAssessmentDigest: null,
      });
      service.confirm("user-a", first, { decision: "post" });
      const transactionId = database.db.select().from(transactions).get()!.id;

      const held = service.confirm("user-a", second, { decision: "post" });
      expect(held).toMatchObject({
        status: "needs_review",
        capture: {
          status: "reviewing",
          decision: "pending",
          duplicateStatus: "possible_duplicate",
          duplicateTransactionId: transactionId,
          duplicateAssessmentDigest: expect.any(String),
          confirmationVersion: 2,
        },
      });
      expect(postedCount()).toBe(1);

      expect(
        service.confirm("user-a", second, {
          decision: "post",
          version: held.capture.confirmationVersion,
          assessmentDigest: held.capture.duplicateAssessmentDigest!,
        }),
      ).toMatchObject({ status: "completed", outcome: { outcome: "posted" } });
      expect(postedCount()).toBe(2);
    });

    it("holds a candidate whose category was removed, keeping its duplicate assessment", async () => {
      const first = await capture();
      service.confirm("user-a", first, { decision: "post" });
      const transactionId = database.db.select().from(transactions).get()!.id;
      const possible = await capture({ idempotencyKey: key("c"), postedAt: "2026-07-27T04:33:00.000Z" });
      const staged = service.edit(
        "user-a",
        possible,
        editInput({ categoryId: "treats-a", transactionTime: "2026-07-27T04:33:00.000Z" }),
      );
      expect(staged).toMatchObject({ duplicateStatus: "possible_duplicate", confirmationVersion: 2 });
      database.db.delete(categories).where(eq(categories.id, "treats-a")).run();

      const held = service.confirm("user-a", possible, {
        decision: "post",
        version: staged.confirmationVersion,
        assessmentDigest: staged.duplicateAssessmentDigest!,
      });
      expect(held).toMatchObject({
        status: "needs_review",
        capture: {
          status: "reviewing",
          decision: "pending",
          duplicateStatus: "possible_duplicate",
          duplicateTransactionId: transactionId,
          duplicateAssessmentDigest: staged.duplicateAssessmentDigest,
          confirmationVersion: 3,
        },
        review: { assessment: null, validationIssues: [{ code: "invalid_category" }] },
      });
      expect(postedCount()).toBe(1);
    });

    it("skips a possible duplicate even when the user's request carries its assessment", async () => {
      const first = await capture();
      service.confirm("user-a", first, { decision: "post" });
      const possible = await capture({ idempotencyKey: key("c"), postedAt: "2026-07-27T04:33:00.000Z" });
      const digest = service.get("user-a", possible).duplicateAssessmentDigest!;

      expect(service.confirm("user-a", possible, { decision: "skip", assessmentDigest: digest })).toMatchObject({
        status: "completed",
        capture: { decision: "skip", resultCode: "SKIPPED_BY_USER", duplicateStatus: "possible_duplicate" },
        outcome: { outcome: "skipped", transactionId: null },
      });
      expect(postedCount()).toBe(1);
    });

    it("keeps the assessment digest within its grammar", async () => {
      const captureId = await capture();
      for (const assessmentDigest of ["", "   ", "d".repeat(129)]) {
        expect(() => service.confirm("user-a", captureId, { decision: "post", assessmentDigest })).toThrow();
      }
      expect(service.get("user-a", captureId).status).toBe("reviewing");
      expect(
        service.confirm("user-a", captureId, { decision: "post", assessmentDigest: ` ${"d".repeat(128)} ` }),
      ).toMatchObject({ status: "completed", outcome: { outcome: "posted" } });
    });

    it("leaves the candidate undecided when the ledger fails to record the confirmation", async () => {
      const captureId = await capture();
      database.sqlite.exec(
        "CREATE TRIGGER refuse_confirmation BEFORE INSERT ON posting_confirmations BEGIN SELECT RAISE(ABORT, 'refused'); END",
      );

      for (const decision of ["post", "skip"]) {
        expect(() => service.confirm("user-a", captureId, { decision })).toThrow("refused");
        expect(() => service.quickConfirm("user-a", captureId, {})).toThrow("refused");
        expect(service.get("user-a", captureId)).toMatchObject({
          status: "reviewing",
          decision: "pending",
          confirmationVersion: 1,
        });
      }

      database.sqlite.exec("DROP TRIGGER refuse_confirmation");
      expect(service.confirm("user-a", captureId, { decision: "skip" })).toMatchObject({
        status: "completed",
        capture: { decision: "skip", resultCode: "SKIPPED_BY_USER" },
      });
      expect(postedCount()).toBe(0);
    });

    it("refuses an unknown or foreign candidate", async () => {
      const captureId = await capture();
      expect(errorCode(() => service.confirm("user-b", captureId, { decision: "post" }))).toEqual({
        code: "NOTIFICATION_CAPTURE_NOT_FOUND",
        status: 404,
        message: "通知候选不存在",
      });
      expect(errorCode(() => service.quickConfirm("user-b", captureId, {}))).toEqual({
        code: "NOTIFICATION_CAPTURE_NOT_FOUND",
        status: 404,
        message: "通知候选不存在",
      });
      expect(() => service.confirm("user-a", captureId, { decision: "maybe" })).toThrow();
      expect(postedCount()).toBe(0);
    });

    it("keeps quick-confirm input to one merchant name", async () => {
      const captureId = await capture({ merchantName: null });
      expect(errorCode(() => service.quickConfirm("user-a", captureId, {}))).toEqual({
        code: "NOTIFICATION_CAPTURE_MERCHANT_REQUIRED",
        status: 422,
        message: "请先填写商户再入账",
      });
      expect(() => service.quickConfirm("user-a", captureId, { merchantName: "   " })).toThrow();
      expect(() => service.quickConfirm("user-a", captureId, { merchantName: "m".repeat(121) })).toThrow();
      expect(service.get("user-a", captureId).status).toBe("reviewing");
      expect(
        service.quickConfirm("user-a", captureId, { merchantName: "m".repeat(120) }),
      ).toMatchObject({ status: "completed", capture: { merchantName: "m".repeat(120) } });
    });

    it("categorizes a quick-confirmed capture by the merchant the user typed", async () => {
      const captureId = await capture({ merchantName: null });
      expect(service.get("user-a", captureId).categoryId).toBe("other-a");

      const result = service.quickConfirm("user-a", captureId, { merchantName: "Harbor Cafe" });
      expect(result).toMatchObject({
        status: "completed",
        capture: {
          merchantName: "Harbor Cafe",
          categoryId: "food-a",
          fieldOrigins: {
            merchantName: "quick_input",
            description: "system_default",
            paymentMethod: "system_default",
            categoryId: "categorization_rule",
          },
        },
      });
      expect(database.db.select().from(transactions).get()).toMatchObject({
        merchantName: "Harbor Cafe",
        categoryId: "food-a",
      });
    });

    it("keeps the parser's merchant and its origin when a quick confirmation adds none", async () => {
      const captureId = await capture({ merchantName: "Harbor Cafe" });
      expect(service.quickConfirm("user-a", captureId, {})).toMatchObject({
        capture: {
          merchantName: "Harbor Cafe",
          categoryId: "food-a",
          fieldOrigins: { merchantName: "parser", categoryId: "categorization_rule" },
        },
      });
    });

    it("asks for an edit when a stored candidate no longer passes ledger validation", async () => {
      const captureId = await capture();
      const stale = { ...database.db.select().from(notificationCaptures).get()!.normalizedData, amountMinor: -5 };
      database.sqlite
        .prepare("update notification_captures set normalized_data = ? where id = ?")
        .run(JSON.stringify(stale), captureId);

      for (const action of [
        () => service.get("user-a", captureId),
        () => service.confirm("user-a", captureId, { decision: "post" }),
        () => service.quickConfirm("user-a", captureId, {}),
      ]) {
        expect(errorCode(action)).toEqual({ code: "NOTIFICATION_CAPTURE_INVALID", status: 409, message: "通知候选的字段已过期，请重新编辑" });
      }
      expect(postedCount()).toBe(0);

      expect(service.edit("user-a", captureId, editInput({ amountMinor: 500 }))).toMatchObject({
        amountMinor: 500,
        status: "reviewing",
      });
    });
  });

  describe("bill enrichment", () => {
    const statement = {
      merchantName: "Riverside Grocer",
      description: "Seasonal fruit box",
      paymentMethod: "Alipay balance",
      categoryId: "treats-a",
    };

    it("posts the candidate with the adopted statement fields and keeps its notification facts", async () => {
      const captureId = await capture({ merchantName: null });
      const result = service.confirmBillEnrichment("user-a", captureId, {
        expectedConfirmationVersion: 1,
        values: { ...statement, merchantName: null },
        adoptedFields: ["description", "categoryId"],
      });

      expect(result).toMatchObject({
        status: "completed",
        capture: {
          amountMinor: 1_880,
          currency: "CNY",
          transactionTime: "2026-07-27T04:30:00.000Z",
          merchantName: null,
          description: "Seasonal fruit box",
          paymentMethod: "Alipay balance",
          categoryId: "treats-a",
          fieldOrigins: {
            merchantName: "parser",
            description: "bill_enrichment",
            paymentMethod: "system_default",
            categoryId: "bill_enrichment",
          },
          resultCode: "IMPORTED",
        },
        outcome: { outcome: "posted" },
      });
      expect(database.db.select().from(transactions).get()).toMatchObject({
        amountMinor: 1_880,
        description: "Seasonal fruit box",
        categoryId: "treats-a",
        transactionTime: "2026-07-27T04:30:00.000Z",
      });
    });

    it("marks every adopted field as coming from the statement", async () => {
      const captureId = await capture();
      const result = service.confirmBillEnrichment("user-a", captureId, {
        expectedConfirmationVersion: 1,
        values: statement,
        adoptedFields: ["merchantName", "description", "paymentMethod", "categoryId"],
      });
      expect(result.capture.fieldOrigins).toEqual({
        merchantName: "bill_enrichment",
        description: "bill_enrichment",
        paymentMethod: "bill_enrichment",
        categoryId: "bill_enrichment",
      });
      expect(result.capture.merchantName).toBe("Riverside Grocer");
    });

    it("refuses a candidate that changed, completed or is not the user's", async () => {
      const edited = await capture();
      service.edit("user-a", edited, editInput({ description: "Changed after review" }));
      const skipped = await capture({ idempotencyKey: key("c"), amountMinor: 700 });
      service.confirm("user-a", skipped, { decision: "skip" });
      const input = { expectedConfirmationVersion: 1, values: statement, adoptedFields: ["description" as const] };

      for (const [userId, captureId] of [
        ["user-a", edited],
        ["user-a", skipped],
        ["user-b", edited],
        ["user-a", "missing"],
      ] as const) {
        expect(errorCode(() => service.confirmBillEnrichment(userId, captureId, input))).toEqual({
          code: "NOTIFICATION_CAPTURE_TARGET_CHANGED",
          status: 409,
          message: "通知候选已变化，请重新核对账单",
        });
      }
      expect(postedCount()).toBe(0);
      expect(service.get("user-a", edited).description).toBe("Changed after review");
    });

    it("refuses a category the user does not own", async () => {
      const captureId = await capture();
      expect(() =>
        service.confirmBillEnrichment("user-a", captureId, {
          expectedConfirmationVersion: 1,
          values: { ...statement, categoryId: "other-b" },
          adoptedFields: ["categoryId"],
        }),
      ).toThrow();
      expect(service.get("user-a", captureId)).toMatchObject({ status: "reviewing", categoryId: "other-a" });
      expect(postedCount()).toBe(0);
    });
  });

  describe("confirming a batch", () => {
    it("reports a removed category instead of a duplicate in a notification batch", async () => {
      const id = await capture();
      const staged = service.edit("user-a", id, editInput({ categoryId: "treats-a" }));
      database.db.delete(categories).where(eq(categories.id, "treats-a")).run();

      expect(
        errorCode(() => service.confirmMany("user-a", {
          items: [{ id, version: staged.confirmationVersion }],
        })),
      ).toEqual({
        code: "BATCH_REVIEW_REQUIRED", status: 409,
        message: "有候选的分类已失效，请重新选择分类。本批均未入账",
      });
      expect(postedCount()).toBe(0);
    });

    it("posts nothing when a selected candidate changed since it was reviewed", async () => {
      const first = await capture();
      const second = await capture({ idempotencyKey: key("c"), amountMinor: 3_300 });
      service.edit("user-a", second, editInput({ amountMinor: 3_400 }));

      expect(
        errorCode(() =>
          service.confirmMany("user-a", { items: [{ id: first, version: 1 }, { id: second, version: 1 }] }),
        ),
      ).toEqual({ code: "BATCH_REVIEW_REQUIRED", status: 409, message: "有候选已变化或需要核对重复，本批均未入账" });
      expect(postedCount()).toBe(0);
      expect(service.get("user-a", first).status).toBe("reviewing");

      const result = service.confirmMany("user-a", {
        items: [{ id: first, version: 1 }, { id: second, version: 2 }],
      });
      expect(result.status).toBe("completed");
      expect(result.outcomes.map((outcome) => outcome.outcome.outcome)).toEqual(["posted", "posted"]);
      expect(database.db.select().from(transactions).all().map((row) => row.amountMinor).sort()).toEqual([1_880, 3_400]);
    });

    it("accepts a candidate that was already posted in the same selection", async () => {
      const first = await capture();
      const second = await capture({ idempotencyKey: key("c"), amountMinor: 3_300 });
      service.confirm("user-a", first, { decision: "post" });

      const result = service.confirmMany("user-a", {
        items: [{ id: first, version: 1 }, { id: second, version: 1 }],
      });
      expect(result.outcomes.map((outcome) => outcome.capture.id)).toEqual([first, second]);
      expect(postedCount()).toBe(2);
    });

    it.each([
      ["an exact duplicate", "2026-07-27T04:30:00.000Z"],
      ["a possible duplicate", "2026-07-27T04:33:00.000Z"],
    ])("posts nothing from a batch holding %s", async (_label, postedAt) => {
      const posted = await capture();
      service.confirm("user-a", posted, { decision: "post" });
      const unique = await capture({ idempotencyKey: key("c"), amountMinor: 3_300 });
      const repeated = await capture({ idempotencyKey: key("d"), postedAt });

      expect(
        errorCode(() =>
          service.confirmMany("user-a", { items: [{ id: unique, version: 1 }, { id: repeated, version: 1 }] }),
        ),
      ).toEqual({ code: "BATCH_REVIEW_REQUIRED", status: 409, message: "有候选已变化或需要核对重复，本批均未入账" });
      expect(postedCount()).toBe(1);
      expect(service.get("user-a", unique).status).toBe("reviewing");
      expect(service.get("user-a", repeated)).toMatchObject({ status: "reviewing", confirmationVersion: 1 });
    });

    it("rejects a batch naming an unknown candidate or the same candidate twice", async () => {
      const first = await capture();
      expect(
        errorCode(() => service.confirmMany("user-a", { items: [{ id: first, version: 1 }, { id: "missing", version: 1 }] })),
      ).toEqual({ code: "NOTIFICATION_CAPTURE_NOT_FOUND", status: 404, message: "通知候选不存在" });
      expect(
        validationMessages(() =>
          service.confirmMany("user-a", { items: [{ id: first, version: 1 }, { id: first, version: 1 }] }),
        ),
      ).toEqual(["每个候选只能选择一次"]);
      expect(() => service.confirmMany("user-a", { items: [] })).toThrow();
      expect(postedCount()).toBe(0);
    });
  });
});
