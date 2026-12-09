import { createHash } from "node:crypto";
import path from "node:path";

import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { eq } from "drizzle-orm";

import { createDatabase } from "@/db/client";
import {
  importBatches,
  importItems,
  storedFiles,
  transactionSupplementalEvidence,
  transactions,
  users,
} from "@/db/schema";
import { createTransactionFingerprint } from "@/lib/fingerprint";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import {
  createDeduplicationService,
  type DeduplicationInput,
} from "@/services/deduplication-service";

describe("deduplication service", () => {
  let database: ReturnType<typeof createDatabase>;
  let service: ReturnType<typeof createDeduplicationService>;
  const base = {
    type: "expense" as const,
    amountMinor: 3580,
    currency: "CNY",
    merchantName: "Mountain Cafe",
    description: "Latte",
    transactionTime: "2026-07-15T04:30:00.000Z",
    source: "alipay" as const,
    platformTransactionId: "ALI-001",
  };

  function insertUser(id: string) {
    database.db
      .insert(users)
      .values({
        id,
        email: `${id}@example.com`,
        passwordHash: "test",
        displayName: id,
        timezone: "Asia/Shanghai",
        createdAt: "2026-07-15T00:00:00.000Z",
        updatedAt: "2026-07-15T00:00:00.000Z",
      })
      .run();
  }

  function insertTransaction(
    id: string,
    facts: Partial<DeduplicationInput> = {},
    userId = "dedupe-user",
  ) {
    const row = { ...base, platformTransactionId: null, ...facts };
    database.db
      .insert(transactions)
      .values({
        id,
        userId,
        ...row,
        createdAt: "2026-07-15T00:00:00.000Z",
        updatedAt: "2026-07-15T00:00:00.000Z",
        fingerprint: createTransactionFingerprint(row),
        duplicateStatus: "unique",
        needsReview: false,
      })
      .run();
  }

  /** The reason a Chinese client shows next to the assessment. */
  function zhReason(assessment: { reason: string | null }) {
    return assessment.reason && localizeServerMessage(assessment.reason, "zh");
  }

  function voidTransaction(id: string) {
    database.db
      .update(transactions)
      .set({ voidedAt: "2026-07-16T00:00:00.000Z" })
      .where(eq(transactions.id, id))
      .run();
  }

  /** An Alipay statement row recorded as evidence for an existing transaction. */
  function insertBillEvidence(
    transactionId: string,
    platformTransactionId: string,
    userId = "dedupe-user",
  ) {
    const now = "2026-07-16T00:00:00.000Z";
    const key = `${userId}-${platformTransactionId}`;
    database.db
      .insert(storedFiles)
      .values({
        id: `file-${key}`,
        userId,
        kind: "bill",
        originalName: "alipay-statement.csv",
        storageKey: `bills/${key}.csv`,
        mimeType: "text/csv",
        extension: "csv",
        size: 128,
        sha256: "0".repeat(64),
        createdAt: now,
      })
      .run();
    database.db
      .insert(importBatches)
      .values({
        id: `batch-${key}`,
        userId,
        fileId: `file-${key}`,
        source: "alipay",
        status: "completed",
        createdAt: now,
        updatedAt: now,
      })
      .run();
    database.db
      .insert(importItems)
      .values({
        id: `item-${key}`,
        userId,
        batchId: `batch-${key}`,
        rowNumber: 2,
        rawData: {},
        validationErrors: [],
        warnings: [],
        createdAt: now,
        updatedAt: now,
      })
      .run();
    database.db
      .insert(transactionSupplementalEvidence)
      .values({
        id: `evidence-${key}`,
        userId,
        transactionId,
        importItemId: `item-${key}`,
        fileId: `file-${key}`,
        source: "alipay",
        platformTransactionId,
        createdAt: now,
      })
      .run();
  }

  beforeEach(() => {
    database = createDatabase(":memory:");
    migrate(database.db, {
      migrationsFolder: path.resolve(process.cwd(), "drizzle"),
    });
    database.db
      .insert(users)
      .values({
        id: "dedupe-user",
        email: "dedupe@example.com",
        passwordHash: "test",
        displayName: "Dedupe",
        timezone: "Asia/Shanghai",
        createdAt: "2026-07-15T00:00:00.000Z",
        updatedAt: "2026-07-15T00:00:00.000Z",
      })
      .run();
    database.db
      .insert(transactions)
      .values({
        id: "existing",
        userId: "dedupe-user",
        ...base,
        createdAt: "2026-07-15T00:00:00.000Z",
        updatedAt: "2026-07-15T00:00:00.000Z",
        fingerprint: createTransactionFingerprint(base),
        duplicateStatus: "unique",
        needsReview: false,
      })
      .run();
    service = createDeduplicationService(database.db);
  });

  afterEach(() => database.sqlite.close());

  it("prioritizes exact platform transaction IDs", () => {
    expect(service.check("dedupe-user", base)).toMatchObject({
      status: "duplicate",
      transactionId: "existing",
      reasonCode: "same_platform_transaction_id",
      algorithmVersion: 3,
      reason: "Identical platform transaction ID",
    });
  });

  it("detects exact fingerprints without a platform ID", () => {
    expect(
      service.check("dedupe-user", { ...base, platformTransactionId: null }),
    ).toMatchObject({
      status: "duplicate",
      reason: "Identical source, amount, merchant, and time",
    });
  });

  it("marks cross-source matches within five minutes as possible duplicates", () => {
    expect(
      service.check("dedupe-user", {
        ...base,
        source: "screenshot",
        platformTransactionId: null,
        transactionTime: "2026-07-15T04:33:00.000Z",
      }),
    ).toMatchObject({
      status: "possible_duplicate",
      transactionId: "existing",
    });
  });

  it("treats the same platform transaction ID from another source as a possible duplicate", () => {
    expect(
      service.check("dedupe-user", {
        ...base,
        source: "screenshot",
        merchantName: null,
        description: null,
        transactionTime: "2026-07-16T04:30:00.000Z",
      }),
    ).toMatchObject({
      status: "possible_duplicate",
      transactionId: "existing",
      reason: "Same platform transaction ID from different import sources",
    });
  });

  it("prefers a same-source platform match when cross-source matches also exist", () => {
    const screenshotRecord = {
      ...base,
      source: "screenshot" as const,
      merchantName: null,
      description: null,
    };
    database.db
      .insert(transactions)
      .values({
        id: "existing-screenshot",
        userId: "dedupe-user",
        ...screenshotRecord,
        createdAt: "2026-07-15T00:00:00.000Z",
        updatedAt: "2026-07-15T00:00:00.000Z",
        fingerprint: createTransactionFingerprint(screenshotRecord),
        duplicateStatus: "unique",
        needsReview: false,
      })
      .run();

    expect(service.check("dedupe-user", screenshotRecord)).toMatchObject({
      status: "duplicate",
      transactionId: "existing-screenshot",
      reason: "Identical platform transaction ID",
    });
  });

  it("leaves unrelated transactions unique", () => {
    expect(
      service.check("dedupe-user", {
        ...base,
        amountMinor: 9999,
        platformTransactionId: null,
      }).status,
    ).toBe("unique");
  });

  it("requires review for missing merchants and cross-channel payment alerts near an existing payment", () => {
    for (const extra of [{ merchantName: null }, { source: "cmb" as const, merchantName: "Card purchase" }]) {
      expect(service.check("dedupe-user", {
        ...base, ...extra, platformTransactionId: null, transactionTime: "2026-07-15T04:30:02.000Z",
      })).toMatchObject({ status: "possible_duplicate", transactionId: "existing" });
    }
  });

  it("does not silently discard distinct same-amount purchases", () => {
    expect(service.check("dedupe-user", {
      ...base, platformTransactionId: "ALI-002", transactionTime: "2026-07-15T04:30:02.000Z",
    })).toMatchObject({ status: "possible_duplicate" });
    expect(service.check("dedupe-user", {
      ...base, merchantName: null, platformTransactionId: null, transactionTime: "2026-07-15T04:31:00.000Z",
    })).toMatchObject({ status: "unique" });
  });

  it("caches only a positive supplemental-evidence table lookup per service instance", () => {
    const getSpy = vi.spyOn(database.db, "get");
    service.check("dedupe-user", { ...base, platformTransactionId: "ALI-CACHE-1" });
    service.check("dedupe-user", { ...base, platformTransactionId: "ALI-CACHE-2" });
    expect(getSpy).toHaveBeenCalledTimes(1);
    getSpy.mockRestore();

    database.sqlite.exec("DROP TABLE transaction_supplemental_evidence");
    const preMigrationService = createDeduplicationService(database.db);
    const preSpy = vi.spyOn(database.db, "get");
    expect(
      preMigrationService.check("dedupe-user", {
        ...base,
        amountMinor: 7777,
        platformTransactionId: "ALI-PRE-1",
      }).status,
    ).toBe("unique");
    expect(
      preMigrationService.check("dedupe-user", {
        ...base,
        amountMinor: 7777,
        platformTransactionId: "ALI-PRE-2",
      }).status,
    ).toBe("unique");
    expect(preSpy).toHaveBeenCalledTimes(2);
    preSpy.mockRestore();
  });

  it.each([
    ["the same platform transaction ID", base, "same_platform_transaction_id", "平台交易号完全相同"],
    [
      "the same platform transaction ID from another source",
      { ...base, source: "screenshot", merchantName: null, transactionTime: "2026-07-16T04:30:00.000Z" },
      "cross_source_platform_transaction_id",
      "平台交易号相同，但来自不同的导入来源",
    ],
    [
      "identical facts",
      { ...base, platformTransactionId: null },
      "exact_fingerprint",
      "来源、金额、商户和时间完全相同",
    ],
    [
      "the same merchant three minutes apart",
      { ...base, source: "screenshot", platformTransactionId: null, transactionTime: "2026-07-15T04:33:00.000Z" },
      "same_amount_merchant_near_time",
      "金额和商户相同，交易时间相差不超过 5 分钟",
    ],
    [
      "a missing merchant ten seconds apart",
      { ...base, merchantName: null, platformTransactionId: null, transactionTime: "2026-07-15T04:30:10.000Z" },
      "same_amount_uncertain_merchant_near_time",
      "30 秒内金额相同，但商户或支付渠道不同或缺失",
    ],
    [
      "another capture channel's label ten seconds apart",
      { ...base, source: "taobao", merchantName: "Order payment", platformTransactionId: null, transactionTime: "2026-07-15T04:30:10.000Z" },
      "same_amount_uncertain_merchant_near_time",
      "30 秒内金额相同，但商户或支付渠道不同或缺失",
    ],
    [
      "a bank debit three minutes after the charge",
      { ...base, source: "cmb", merchantName: "Card purchase", platformTransactionId: null, transactionTime: "2026-07-15T04:33:00.000Z" },
      "bank_payment_near_time",
      "银行扣款与支付 App 交易在 5 分钟内金额相同，商户名称可能不同",
    ],
  ] as const)("explains a match on %s in the words users read", (_, input, reasonCode, reason) => {
    const assessment = service.check("dedupe-user", input);
    expect(assessment).toMatchObject({ transactionId: "existing", reasonCode });
    expect(zhReason(assessment)).toBe(reason);
  });

  describe("scope of the comparison", () => {
    it("reports the SHA-256 fingerprint of the normalized facts with a unique verdict", () => {
      const material = "alipay|expense|9900|CNY|mountain cafe|2026-07-15T04:30:00.000Z";
      expect(
        service.check("dedupe-user", {
          ...base,
          amountMinor: 9900,
          merchantName: "  MOUNTAIN   Cafe ",
          transactionTime: "2026-07-15T12:30:00+08:00",
          platformTransactionId: null,
        }),
      ).toEqual({
        status: "unique",
        transactionId: null,
        reason: null,
        reasonCode: null,
        algorithmVersion: 3,
        fingerprint: createHash("sha256").update(material).digest("hex"),
      });
    });

    it("matches an exact fingerprint whatever offset the same instant is written in", () => {
      expect(
        service.check("dedupe-user", {
          ...base,
          merchantName: "MOUNTAIN CAFE",
          transactionTime: "2026-07-15T12:30:00+08:00",
          platformTransactionId: null,
        }),
      ).toMatchObject({
        status: "duplicate",
        transactionId: "existing",
        reasonCode: "exact_fingerprint",
      });
    });

    it("never compares against another user's ledger", () => {
      insertUser("other-user");
      expect(service.check("other-user", base)).toMatchObject({
        status: "unique",
        transactionId: null,
      });
    });

    it("no longer matches a voided transaction by platform ID, fingerprint or time", () => {
      voidTransaction("existing");
      expect(service.check("dedupe-user", base)).toMatchObject({
        status: "unique",
        transactionId: null,
      });
    });

    it("leaves the transaction being amended out of its own assessment", () => {
      expect(
        service.check("dedupe-user", base, { excludeTransactionId: "existing" }),
      ).toMatchObject({ status: "unique", transactionId: null });

      insertTransaction("receipt", {
        source: "screenshot",
        transactionTime: "2026-07-15T04:32:00.000Z",
      });
      expect(
        service.check("dedupe-user", base, { excludeTransactionId: "existing" }),
      ).toMatchObject({ status: "possible_duplicate", transactionId: "receipt" });
    });
  });

  describe("same merchant within five minutes", () => {
    // A screenshot of the Alipay payment: fingerprints differ by source.
    const screenshot = { ...base, source: "screenshot" as const, platformTransactionId: null };

    it.each([
      ["exactly five minutes later", "2026-07-15T04:35:00.000Z"],
      ["exactly five minutes earlier", "2026-07-15T04:25:00.000Z"],
    ])("is a possible duplicate %s", (_, transactionTime) => {
      expect(
        service.check("dedupe-user", { ...screenshot, transactionTime }),
      ).toMatchObject({
        status: "possible_duplicate",
        transactionId: "existing",
        reasonCode: "same_amount_merchant_near_time",
        algorithmVersion: 3,
      });
    });

    it.each([
      ["five minutes and a millisecond later", "2026-07-15T04:35:00.001Z"],
      ["five minutes and a millisecond earlier", "2026-07-15T04:24:59.999Z"],
    ])("is unique %s", (_, transactionTime) => {
      expect(
        service.check("dedupe-user", { ...screenshot, transactionTime }).status,
      ).toBe("unique");
    });

    it("compares merchants after normalization", () => {
      expect(
        service.check("dedupe-user", {
          ...screenshot,
          merchantName: "MOUNTAIN-CAFE!",
          transactionTime: "2026-07-15T04:33:00.000Z",
        }),
      ).toMatchObject({
        status: "possible_duplicate",
        reasonCode: "same_amount_merchant_near_time",
      });
    });

    it.each([
      ["a different merchant", { merchantName: "Harbor Books" }],
      ["a different currency", { currency: "USD" }],
      ["a different type", { type: "refund" as const }],
      ["a different amount", { amountMinor: 3581 }],
    ])("is unique with %s", (_, change) => {
      expect(
        service.check("dedupe-user", {
          ...screenshot,
          ...change,
          transactionTime: "2026-07-15T04:33:00.000Z",
        }).status,
      ).toBe("unique");
    });
  });

  describe("same amount within 30 seconds", () => {
    const alert = { ...base, merchantName: null, platformTransactionId: null };

    it.each([
      ["30 seconds later", "2026-07-15T04:30:30.000Z"],
      ["30 seconds earlier", "2026-07-15T04:29:30.000Z"],
    ])("flags a payment without a merchant %s", (_, transactionTime) => {
      expect(
        service.check("dedupe-user", { ...alert, transactionTime }),
      ).toMatchObject({
        status: "possible_duplicate",
        transactionId: "existing",
        reasonCode: "same_amount_uncertain_merchant_near_time",
      });
    });

    it("keeps a payment without a merchant unique 30 seconds and a millisecond later", () => {
      expect(
        service.check("dedupe-user", {
          ...alert,
          transactionTime: "2026-07-15T04:30:30.001Z",
        }).status,
      ).toBe("unique");
    });

    it("flags a named payment near an existing payment without a merchant", () => {
      insertTransaction("anonymous", {
        amountMinor: 5100,
        merchantName: null,
        transactionTime: "2026-07-15T06:00:00.000Z",
      });
      expect(
        service.check("dedupe-user", {
          ...base,
          amountMinor: 5100,
          merchantName: "Harbor Books",
          transactionTime: "2026-07-15T06:00:20.000Z",
          platformTransactionId: null,
        }),
      ).toMatchObject({
        status: "possible_duplicate",
        transactionId: "anonymous",
        reasonCode: "same_amount_uncertain_merchant_near_time",
      });
    });

    it("does not call two payments without merchants the same merchant", () => {
      insertTransaction("anonymous", {
        amountMinor: 5100,
        merchantName: null,
        transactionTime: "2026-07-15T06:00:00.000Z",
      });
      const anonymous = {
        ...alert,
        amountMinor: 5100,
        source: "wechat" as const,
      };
      expect(
        service.check("dedupe-user", {
          ...anonymous,
          transactionTime: "2026-07-15T06:00:10.000Z",
        }),
      ).toMatchObject({
        status: "possible_duplicate",
        reasonCode: "same_amount_uncertain_merchant_near_time",
      });
      expect(
        service.check("dedupe-user", {
          ...anonymous,
          transactionTime: "2026-07-15T06:03:00.000Z",
        }).status,
      ).toBe("unique");
    });

    it.each([
      ["taobao", "alipay"],
      ["pinduoduo", "wechat"],
      ["jd", "alipay"],
      ["pupu", "wechat"],
      ["xianyu", "alipay"],
      ["wechat", "alipay"],
      ["cmb", "alipay"],
      ["alipay", "cmb"],
    ] as const)(
      "flags a %s capture near a %s payment even when the merchant labels differ",
      (source, existingSource) => {
        insertTransaction("captured", {
          source: existingSource,
          amountMinor: 2600,
          merchantName: "Payee as the first app shows it",
          transactionTime: "2026-07-15T09:00:00.000Z",
        });
        expect(
          service.check("dedupe-user", {
            ...base,
            source,
            amountMinor: 2600,
            merchantName: "Payee as the second app shows it",
            transactionTime: "2026-07-15T09:00:10.000Z",
            platformTransactionId: null,
          }),
        ).toMatchObject({
          status: "possible_duplicate",
          transactionId: "captured",
          reasonCode: "same_amount_uncertain_merchant_near_time",
        });
      },
    );

    it.each([
      ["the same capture channel", "alipay", "alipay", "2026-07-15T09:00:10.000Z"],
      ["a manual entry", "manual", "alipay", "2026-07-15T09:00:10.000Z"],
      ["a screenshot", "screenshot", "wechat", "2026-07-15T09:00:10.000Z"],
      ["another capture channel 31 seconds later", "taobao", "alipay", "2026-07-15T09:00:31.000Z"],
    ] as const)(
      "keeps differently named payments apart from %s",
      (_, source, existingSource, transactionTime) => {
        insertTransaction("captured", {
          source: existingSource,
          amountMinor: 2600,
          merchantName: "Corner Bakery",
          transactionTime: "2026-07-15T09:00:00.000Z",
        });
        expect(
          service.check("dedupe-user", {
            ...base,
            source,
            amountMinor: 2600,
            merchantName: "Harbor Books",
            transactionTime,
            platformTransactionId: null,
          }).status,
        ).toBe("unique");
      },
    );
  });

  describe("bank debit and payment-app charge within five minutes", () => {
    function checkPair(
      existing: Partial<DeduplicationInput>,
      incoming: Partial<DeduplicationInput>,
    ) {
      insertTransaction("first", {
        amountMinor: 8800,
        merchantName: "Payee as the first channel shows it",
        transactionTime: "2026-07-15T10:00:00.000Z",
        ...existing,
      });
      return service.check("dedupe-user", {
        ...base,
        amountMinor: 8800,
        merchantName: "Payee as the second channel shows it",
        transactionTime: "2026-07-15T10:03:00.000Z",
        platformTransactionId: null,
        ...incoming,
      });
    }

    it.each([
      ["cmb", "alipay"],
      ["cmb", "wechat"],
      ["alipay", "cmb"],
      ["wechat", "cmb"],
    ] as const)("flags a %s expense three minutes after a %s expense", (source, existingSource) => {
      expect(checkPair({ source: existingSource }, { source })).toMatchObject({
        status: "possible_duplicate",
        transactionId: "first",
        reasonCode: "bank_payment_near_time",
        algorithmVersion: 3,
      });
    });

    it("flags a bank debit exactly five minutes after the payment-app charge", () => {
      expect(
        checkPair(
          { source: "alipay" },
          { source: "cmb", transactionTime: "2026-07-15T10:05:00.000Z" },
        ).reasonCode,
      ).toBe("bank_payment_near_time");
    });

    it.each([
      ["more than five minutes apart", { source: "alipay" }, { source: "cmb", transactionTime: "2026-07-15T10:05:00.001Z" }],
      ["for income", { source: "alipay", type: "income" }, { source: "cmb", type: "income" }],
      ["for a shopping app", { source: "taobao" }, { source: "cmb" }],
      ["between two bank debits", { source: "cmb" }, { source: "cmb" }],
      ["between two payment apps", { source: "alipay" }, { source: "wechat" }],
    ] as const)("does not pair them %s", (_, existing, incoming) => {
      expect(checkPair(existing, incoming).status).toBe("unique");
    });
  });

  describe("supplemental bill evidence", () => {
    // A payment notification posted without a platform ID, later enriched by
    // an Alipay statement row whose transaction ID is kept as evidence.
    const billRow = {
      ...base,
      amountMinor: 4200,
      merchantName: "Corner Bakery",
      transactionTime: "2026-07-15T08:01:00.000Z",
      platformTransactionId: "ALI-BILL-7",
    };

    beforeEach(() => {
      insertTransaction("notified", {
        amountMinor: 4200,
        merchantName: null,
        description: null,
        transactionTime: "2026-07-15T08:00:00.000Z",
      });
      insertBillEvidence("notified", "ALI-BILL-7");
    });

    it("treats a re-imported statement row as a duplicate of the transaction it enriched", () => {
      const assessment = service.check("dedupe-user", billRow);
      expect(assessment).toMatchObject({
        status: "duplicate",
        transactionId: "notified",
        reasonCode: "same_platform_transaction_id",
      });
      expect(zhReason(assessment)).toBe("平台交易号已作为账单补充凭证关联");
    });

    it("asks for review when another source reports the same platform ID", () => {
      const assessment = service.check("dedupe-user", { ...billRow, source: "screenshot" });
      expect(assessment).toMatchObject({
        status: "possible_duplicate",
        transactionId: "notified",
        reasonCode: "cross_source_platform_transaction_id",
      });
      expect(zhReason(assessment)).toBe("平台交易号已关联到其他来源的交易");
    });

    it("keeps finding evidence for later rows checked by the same service", () => {
      // An import checks every statement row with one service instance.
      expect(service.check("dedupe-user", { ...billRow, platformTransactionId: "ALI-BILL-1" }).status).toBe(
        "unique",
      );
      expect(service.check("dedupe-user", billRow)).toMatchObject({
        status: "duplicate",
        transactionId: "notified",
      });
    });

    it("matches only the same platform ID of the same user", () => {
      expect(
        service.check("dedupe-user", {
          ...billRow,
          platformTransactionId: "ALI-BILL-8",
        }),
      ).toMatchObject({ status: "unique", transactionId: null });

      insertUser("other-user");
      insertTransaction("other-notified", { amountMinor: 4200 }, "other-user");
      insertBillEvidence("other-notified", "ALI-BILL-9", "other-user");
      expect(
        service.check("dedupe-user", {
          ...billRow,
          platformTransactionId: "ALI-BILL-9",
        }),
      ).toMatchObject({ status: "unique", transactionId: null });
    });

    it("ignores evidence of a voided transaction so the statement row can be posted", () => {
      voidTransaction("notified");

      expect(service.check("dedupe-user", billRow)).toMatchObject({
        status: "unique",
        transactionId: null,
      });
    });
  });
});
