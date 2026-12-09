import path from "node:path";

import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDatabase } from "@/db/client";
import {
  categories,
  merchantCategoryRules,
  transactionRevisions,
  transactions,
  users,
} from "@/db/schema";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import {
  createLedgerTransactionService,
  LedgerTransactionError,
  type LedgerFacts,
  type TransactionAmendmentCommand,
} from "@/services/ledger-transaction";

const POSTED_AT = "2026-07-20T08:00:00.000Z";
const AMENDED_AT = "2026-07-21T09:30:00.000Z";

const latte: LedgerFacts = {
  type: "expense",
  amountMinor: 3580,
  currency: "CNY",
  merchantName: "Mountain Cafe",
  description: "Latte",
  categoryId: "food-a",
  transactionTime: "2026-07-16T04:30:00.000Z",
  paymentMethod: "Alipay balance",
};

const books: LedgerFacts = {
  ...latte,
  amountMinor: 7200,
  merchantName: "Hill Bookshop",
  description: "Paperback",
  transactionTime: "2026-07-16T06:00:00.000Z",
};

describe("Transaction Amendment", () => {
  let database: ReturnType<typeof createDatabase>;
  let ledger: ReturnType<typeof createLedgerTransactionService>;
  let confirmations = 0;

  function post(facts: LedgerFacts, userId = "user-a") {
    confirmations += 1;
    const result = ledger.confirmPosting(userId, {
      identity: { id: `confirmation-${confirmations}`, version: 1 },
      items: [
        {
          sourceItemRef: `item-${confirmations}`,
          decision: "post",
          candidate: { facts, provenance: { kind: "manual" } },
        },
      ],
    });
    const outcome = result.status === "completed" ? result.items[0] : null;
    if (outcome?.outcome !== "posted") throw new Error("expected a posted candidate");
    return {
      transactionId: outcome.transactionId!,
      revisionId: outcome.revisionId!,
    };
  }

  function amendment(
    posted: { transactionId: string; revisionId: string },
    facts: LedgerFacts,
    rest: Partial<TransactionAmendmentCommand> = {},
  ): TransactionAmendmentCommand {
    return {
      transactionId: posted.transactionId,
      expectedRevisionId: posted.revisionId,
      operationId: "amend-1",
      facts,
      learnCategoryRule: false,
      ...rest,
    };
  }

  function amendCompleted(userId: string, command: TransactionAmendmentCommand) {
    const outcome = ledger.amendTransaction(userId, command);
    if (outcome.status !== "completed") {
      throw new Error(`expected completed amendment, got ${outcome.status}`);
    }
    return outcome;
  }

  function rejectionOf(userId: string, command: TransactionAmendmentCommand) {
    try {
      ledger.amendTransaction(userId, command);
    } catch (error) {
      if (!(error instanceof LedgerTransactionError)) throw error;
      return {
        code: error.code,
        status: error.status,
        message: localizeServerMessage(error.message, "zh"),
      };
    }
    throw new Error("expected the amendment to be rejected");
  }

  function transactionRow(id: string) {
    return database.db
      .select()
      .from(transactions)
      .where(eq(transactions.id, id))
      .get();
  }

  function revisionsOf(transactionId: string) {
    return database.db
      .select()
      .from(transactionRevisions)
      .where(eq(transactionRevisions.transactionId, transactionId))
      .orderBy(transactionRevisions.revisionNumber)
      .all();
  }

  beforeEach(() => {
    confirmations = 0;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(POSTED_AT));
    database = createDatabase(":memory:");
    migrate(database.db, {
      migrationsFolder: path.resolve(process.cwd(), "drizzle"),
    });
    const seededAt = "2026-07-16T00:00:00.000Z";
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
      .values(
        [
          ["food-a", "user-a"],
          ["books-a", "user-a"],
          ["food-b", "user-b"],
        ].map(([id, userId]) => ({
          id: id!,
          userId: userId!,
          name: id!,
          kind: "expense" as const,
          isSystem: false,
          sortOrder: 0,
          createdAt: seededAt,
          updatedAt: seededAt,
        })),
      )
      .run();
    ledger = createLedgerTransactionService(database.db);
  });

  afterEach(() => {
    database.sqlite.close();
    vi.useRealTimers();
  });

  it("moves the transaction to a new amendment revision that keeps its provenance", () => {
    const posted = post(latte);
    const before = transactionRow(posted.transactionId)!;
    vi.setSystemTime(new Date(AMENDED_AT));
    const corrected = { ...latte, amountMinor: 4200, description: "Latte and cake" };

    const outcome = amendCompleted(
      "user-a",
      amendment(posted, corrected, { operationId: "amend-cake" }),
    );

    expect(outcome).toEqual({
      status: "completed",
      transactionId: posted.transactionId,
      revisionId: expect.any(String),
      revisionNumber: 2,
    });
    const after = transactionRow(posted.transactionId)!;
    expect(after).toEqual({
      ...before,
      ...corrected,
      fingerprint: expect.any(String),
      currentRevisionId: outcome.revisionId,
      revisionNumber: 2,
      updatedAt: AMENDED_AT,
    });
    expect(after.fingerprint).not.toBe(before.fingerprint);
    const [posting, amended] = revisionsOf(posted.transactionId);
    expect(posting).toMatchObject({ id: posted.revisionId, factsSnapshot: latte });
    expect(amended).toEqual({
      id: outcome.revisionId,
      transactionId: posted.transactionId,
      userId: "user-a",
      revisionNumber: 2,
      kind: "amendment",
      factsSnapshot: corrected,
      provenanceSnapshot: { kind: "manual" },
      actorUserId: "user-a",
      confirmationRowId: null,
      operationId: "amend-cake",
      commandDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      duplicateAssessment: {
        status: "unique",
        fingerprint: after.fingerprint,
        reasonCode: null,
        matchedTransactionId: null,
        matchedCandidateRef: null,
        algorithmVersion: 3,
      },
      duplicateOverride: null,
      createdAt: AMENDED_AT,
    });
  });

  it("clears review and duplicate flags once the user corrects a transaction", () => {
    const posted = post(latte);
    database.db
      .update(transactions)
      .set({ needsReview: true, duplicateStatus: "possible_duplicate" })
      .where(eq(transactions.id, posted.transactionId))
      .run();

    amendCompleted("user-a", amendment(posted, { ...latte, description: "Mocha" }));

    expect(transactionRow(posted.transactionId)).toMatchObject({
      needsReview: false,
      duplicateStatus: "unique",
    });
  });

  it("does not match the transaction being amended as its own duplicate", () => {
    const posted = post(latte);

    const outcome = amendCompleted("user-a", amendment(posted, latte));

    expect(outcome.revisionNumber).toBe(2);
    expect(transactionRow(posted.transactionId)?.duplicateStatus).toBe("unique");
  });

  it("numbers each later amendment after the current revision", () => {
    const posted = post(latte);
    const second = amendCompleted(
      "user-a",
      amendment(posted, { ...latte, amountMinor: 3600 }, { operationId: "amend-2" }),
    );

    const third = amendCompleted(
      "user-a",
      amendment(
        { transactionId: posted.transactionId, revisionId: second.revisionId },
        { ...latte, amountMinor: 3700 },
        { operationId: "amend-3" },
      ),
    );

    expect(third.revisionNumber).toBe(3);
    expect(transactionRow(posted.transactionId)).toMatchObject({
      amountMinor: 3700,
      currentRevisionId: third.revisionId,
      revisionNumber: 3,
    });
    expect(revisionsOf(posted.transactionId).map((r) => r.revisionNumber)).toEqual([
      1, 2, 3,
    ]);
  });

  describe("operation identity", () => {
    it("rejects a reused operation id bound to another amendment", () => {
      const posted = post(latte);
      amendCompleted("user-a", amendment(posted, { ...latte, amountMinor: 3600 }));

      expect(
        rejectionOf("user-a", amendment(posted, { ...latte, amountMinor: 3700 })),
      ).toEqual({
        code: "IDEMPOTENCY_CONFLICT",
        status: 409,
        message: "该修改操作的标识已用于其他请求",
      });
      expect(transactionRow(posted.transactionId)?.amountMinor).toBe(3600);
    });

    it("rejects an operation id already used to void a transaction", () => {
      const voided = post(books);
      ledger.voidTransaction("user-a", {
        operationId: "shared-operation",
        targets: [
          {
            transactionId: voided.transactionId,
            expectedRevisionId: voided.revisionId,
          },
        ],
      });
      const posted = post(latte);

      expect(
        rejectionOf(
          "user-a",
          amendment(posted, latte, { operationId: "shared-operation" }),
        ),
      ).toMatchObject({ code: "IDEMPOTENCY_CONFLICT", status: 409 });
      expect(revisionsOf(posted.transactionId)).toHaveLength(1);
    });

    it("keeps each user's operation ids apart", () => {
      amendCompleted("user-a", amendment(post(latte), { ...latte, amountMinor: 3600 }));
      const ofB = post({ ...books, categoryId: "food-b" }, "user-b");

      const outcome = amendCompleted(
        "user-b",
        amendment(ofB, { ...books, categoryId: "food-b", amountMinor: 7300 }),
      );

      expect(outcome).toMatchObject({ transactionId: ofB.transactionId, revisionNumber: 2 });
      expect(transactionRow(ofB.transactionId)?.amountMinor).toBe(7300);
    });
  });

  describe("rejections", () => {
    it.each<[string, string]>([
      ["does not exist", "user-a"],
      ["belongs to another user", "user-b"],
    ])("rejects a transaction that %s", (_, userId) => {
      const posted = post(latte);
      const target = userId === "user-a"
        ? { ...posted, transactionId: "missing-transaction" }
        : posted;

      expect(rejectionOf(userId, amendment(target, books))).toEqual({
        code: "TRANSACTION_NOT_FOUND",
        status: 404,
        message: "交易不存在",
      });
      expect(revisionsOf(posted.transactionId)).toHaveLength(1);
    });

    it("rejects a voided transaction", () => {
      const posted = post(latte);
      ledger.voidTransaction("user-a", {
        operationId: "void-1",
        targets: [
          { transactionId: posted.transactionId, expectedRevisionId: posted.revisionId },
        ],
      });
      const current = transactionRow(posted.transactionId)!;

      expect(
        rejectionOf(
          "user-a",
          amendment(
            { ...posted, revisionId: current.currentRevisionId! },
            books,
          ),
        ),
      ).toEqual({
        code: "TRANSACTION_VOIDED",
        status: 409,
        message: "已作废的交易不能修改",
      });
    });

    it("returns a revision conflict for a stale expected revision", () => {
      const posted = post(latte);
      const first = amendCompleted(
        "user-a",
        amendment(posted, { ...latte, amountMinor: 3600 }),
      );

      expect(
        ledger.amendTransaction(
          "user-a",
          amendment(posted, { ...latte, amountMinor: 3700 }, { operationId: "amend-2" }),
        ),
      ).toEqual({
        status: "revision_conflict",
        transactionId: posted.transactionId,
        currentRevisionId: first.revisionId,
      });
      expect(revisionsOf(posted.transactionId)).toHaveLength(2);
    });

    it("rejects a current revision that belongs to another transaction", () => {
      const other = post(books);
      const posted = post(latte);
      database.db
        .update(transactions)
        .set({ currentRevisionId: other.revisionId })
        .where(eq(transactions.id, posted.transactionId))
        .run();

      expect(
        rejectionOf(
          "user-a",
          amendment({ ...posted, revisionId: other.revisionId }, latte),
        ),
      ).toEqual({
        code: "REVISION_NOT_FOUND",
        status: 409,
        message: "交易版本不存在",
      });
    });

    it("rejects a category the user cannot use", () => {
      const posted = post(latte);

      expect(
        rejectionOf("user-a", amendment(posted, { ...latte, categoryId: "food-b" })),
      ).toMatchObject({ code: "INVALID_CATEGORY", status: 422 });
      expect(revisionsOf(posted.transactionId)).toHaveLength(1);
    });

    it("rejects an amendment into an exact duplicate of another transaction", () => {
      post(latte);
      const posted = post(books);

      expect(rejectionOf("user-a", amendment(posted, latte))).toEqual({
        code: "DUPLICATE_TRANSACTION",
        status: 409,
        message: "来源、金额、商户和时间完全相同",
      });
      expect(transactionRow(posted.transactionId)).toMatchObject(books);
      expect(revisionsOf(posted.transactionId)).toHaveLength(1);
    });
  });

  describe("Possible Duplicate review", () => {
    const nearLatte = {
      ...latte,
      description: "Second latte",
      transactionTime: "2026-07-16T04:34:00.000Z",
    };

    it("asks for review again when the override does not match the current assessment", () => {
      const first = post(latte);
      const posted = post(books);

      const review = ledger.amendTransaction("user-a", amendment(posted, nearLatte));
      if (review.status !== "needs_review") throw new Error("expected review");
      expect(review).toEqual({
        status: "needs_review",
        transactionId: posted.transactionId,
        assessment: {
          status: "possible_duplicate",
          fingerprint: expect.any(String),
          reasonCode: "same_amount_merchant_near_time",
          matchedTransactionId: first.transactionId,
          matchedCandidateRef: null,
          algorithmVersion: 3,
        },
        assessmentDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      });

      expect(
        ledger.amendTransaction(
          "user-a",
          amendment(posted, nearLatte, {
            operationId: "amend-2",
            duplicateOverride: { assessmentDigest: "0".repeat(64) },
          }),
        ),
      ).toEqual(review);
      expect(revisionsOf(posted.transactionId)).toHaveLength(1);

      const override = { assessmentDigest: review.assessmentDigest };
      const amended = amendCompleted(
        "user-a",
        amendment(posted, nearLatte, { operationId: "amend-3", duplicateOverride: override }),
      );
      expect(transactionRow(posted.transactionId)).toMatchObject({
        ...nearLatte,
        duplicateStatus: "possible_duplicate",
      });
      expect(revisionsOf(posted.transactionId)[1]).toMatchObject({
        id: amended.revisionId,
        duplicateAssessment: review.assessment,
        duplicateOverride: override,
      });
    });
  });

  describe("Category Rule Learning", () => {
    function rules() {
      return database.db.select().from(merchantCategoryRules).all();
    }

    it("does not learn a rule unless the user asks", () => {
      amendCompleted("user-a", amendment(post(latte), { ...latte, categoryId: "books-a" }));

      expect(rules()).toEqual([]);
    });

    it("amends a transaction to no category when no rule is learned", () => {
      const posted = post(latte);

      amendCompleted("user-a", amendment(posted, { ...latte, categoryId: null }));

      expect(transactionRow(posted.transactionId)?.categoryId).toBeNull();
      expect(rules()).toEqual([]);
    });

    it("replaces the learned category for a merchant on a later amendment", () => {
      const posted = post(latte);
      vi.setSystemTime(new Date(AMENDED_AT));
      const first = amendCompleted(
        "user-a",
        amendment(posted, latte, { learnCategoryRule: true }),
      );
      const laterAt = "2026-07-22T10:00:00.000Z";
      vi.setSystemTime(new Date(laterAt));

      amendCompleted(
        "user-a",
        amendment(
          { transactionId: posted.transactionId, revisionId: first.revisionId },
          { ...latte, categoryId: "books-a" },
          { operationId: "amend-2", learnCategoryRule: true },
        ),
      );

      expect(rules()).toEqual([
        expect.objectContaining({
          userId: "user-a",
          categoryId: "books-a",
          normalizedMerchantName: "mountain cafe",
          matchType: "exact",
          createdAt: AMENDED_AT,
          updatedAt: laterAt,
        }),
      ]);
    });

    it.each<[string, Partial<LedgerFacts>]>([
      ["no category", { categoryId: null }],
      ["no merchant", { merchantName: null }],
      ["a merchant that normalises to nothing", { merchantName: " ・ " }],
    ])("rejects learning a rule with %s and keeps the transaction unchanged", (_, change) => {
      const posted = post(latte);

      expect(
        rejectionOf(
          "user-a",
          amendment(posted, { ...latte, ...change }, { learnCategoryRule: true }),
        ),
      ).toEqual({
        code: "INVALID_CATEGORY_RULE",
        status: 422,
        message: "记住分类需要填写商户和分类",
      });
      expect(rules()).toEqual([]);
      expect(revisionsOf(posted.transactionId)).toHaveLength(1);
      expect(transactionRow(posted.transactionId)).toMatchObject(latte);
    });
  });
});
