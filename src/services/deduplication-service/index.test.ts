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
      expect(service.check("dedupe-user", billRow)).toMatchObject({
        status: "duplicate",
        transactionId: "notified",
        reasonCode: "same_platform_transaction_id",
      });
    });

    it("asks for review when another source reports the same platform ID", () => {
      expect(
        service.check("dedupe-user", { ...billRow, source: "screenshot" }),
      ).toMatchObject({
        status: "possible_duplicate",
        transactionId: "notified",
        reasonCode: "cross_source_platform_transaction_id",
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
