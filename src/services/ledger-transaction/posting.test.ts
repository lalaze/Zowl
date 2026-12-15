import path from "node:path";

import { asc, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDatabase } from "@/db/client";
import {
  categories,
  postingConfirmationItems,
  postingConfirmations,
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

const NOW = "2026-07-20T08:00:00.000Z";

function manualItem(
  sourceItemRef: string,
  facts: Partial<Item["candidate"]["facts"]> = {},
  decision: Item["decision"] = "post",
): Item {
  return {
    sourceItemRef,
    decision,
    candidate: {
      facts: {
        type: "expense",
        amountMinor: 3580,
        currency: "CNY",
        merchantName: "Mountain Cafe",
        description: "Latte",
        categoryId: "food-a",
        transactionTime: "2026-07-16T04:30:00.000Z",
        paymentMethod: "Alipay balance",
        ...facts,
      },
      provenance: { kind: "manual" },
    },
  };
}

function command(id: string, items: Item[], version = 1): PostingConfirmationCommand {
  return { identity: { id, version }, items };
}

describe("Ledger posting confirmation", () => {
  let database: ReturnType<typeof createDatabase>;
  let ledger: ReturnType<typeof createLedgerTransactionService>;

  function confirmCompleted(userId: string, input: PostingConfirmationCommand) {
    const result = ledger.confirmPosting(userId, input);
    if (result.status !== "completed") {
      throw new Error(`expected completed confirmation, got ${result.status}`);
    }
    return result;
  }

  function confirmNeedsReview(userId: string, input: PostingConfirmationCommand) {
    const result = ledger.confirmPosting(userId, input);
    if (result.status !== "needs_review") {
      throw new Error(`expected needs_review, got ${result.status}`);
    }
    return result;
  }

  function confirmationRow(confirmationId: string) {
    return database.db
      .select()
      .from(postingConfirmations)
      .where(eq(postingConfirmations.confirmationId, confirmationId))
      .get();
  }

  function auditItems(confirmationId: string) {
    return database.db
      .select()
      .from(postingConfirmationItems)
      .where(
        eq(
          postingConfirmationItems.confirmationRowId,
          confirmationRow(confirmationId)!.id,
        ),
      )
      .orderBy(asc(postingConfirmationItems.ordinal))
      .all();
  }

  function transactionRow(id: string) {
    return database.db
      .select()
      .from(transactions)
      .where(eq(transactions.id, id))
      .get();
  }

  function revisionRow(id: string) {
    return database.db
      .select()
      .from(transactionRevisions)
      .where(eq(transactionRevisions.id, id))
      .get();
  }

  function ledgerCounts() {
    return {
      transactions: database.db.select().from(transactions).all().length,
      revisions: database.db.select().from(transactionRevisions).all().length,
      confirmations: database.db.select().from(postingConfirmations).all().length,
    };
  }

  function rejectionOf(run: () => unknown) {
    try {
      run();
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

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(NOW));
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
    const category = (
      id: string,
      userId: string,
      kind: "expense" | "income" | "both",
    ) => ({
      id,
      userId,
      name: id,
      kind,
      isSystem: false,
      sortOrder: 0,
      createdAt: seededAt,
      updatedAt: seededAt,
    });
    database.db
      .insert(categories)
      .values([
        category("food-a", "user-a", "expense"),
        category("salary-a", "user-a", "income"),
        category("mixed-a", "user-a", "both"),
        category("food-b", "user-b", "expense"),
      ])
      .run();
    ledger = createLedgerTransactionService(database.db);
  });

  afterEach(() => {
    database.sqlite.close();
    vi.useRealTimers();
  });

  it("replays a duplicate of a candidate posted earlier in the same confirmation with its transaction", () => {
    const input = command("cohort-replay", [
      manualItem("first"),
      manualItem("second"),
    ]);

    const original = confirmCompleted("user-a", input);
    const postedId = original.items[0]!.transactionId;

    expect(original.items[1]).toEqual({
      sourceItemRef: "second",
      outcome: "duplicate",
      transactionId: postedId,
      revisionId: null,
    });
    expect(ledger.confirmPosting("user-a", input)).toEqual(original);
  });

  it("replays a duplicate of an earlier confirmation with the matched transaction", () => {
    const earlier = confirmCompleted(
      "user-a",
      command("earlier", [manualItem("earlier-item")]),
    );
    const input = command("later", [manualItem("later-item")]);

    const original = confirmCompleted("user-a", input);

    expect(original.items).toEqual([
      {
        sourceItemRef: "later-item",
        outcome: "duplicate",
        transactionId: earlier.items[0]!.transactionId,
        revisionId: null,
      },
    ]);
    expect(ledger.confirmPosting("user-a", input)).toEqual(original);
  });

  it("records each candidate's outcome, assessment and counts in the confirmation audit", () => {
    const earlier = confirmCompleted(
      "user-a",
      command("earlier", [manualItem("earlier-item")]),
    );
    const earlierId = earlier.items[0]!.transactionId!;
    const input = command(
      "mixed",
      [
        manualItem("duplicate-item"),
        manualItem("posted-item", {
          amountMinor: 7200,
          merchantName: "Hill Bookshop",
          transactionTime: "2026-07-16T06:00:00.000Z",
        }),
        manualItem(
          "skipped-item",
          { amountMinor: 900, merchantName: "Corner Bakery" },
          "skip",
        ),
      ],
      2,
    );

    const result = confirmCompleted("user-a", input);
    const posted = result.items[1]!;

    expect(result).toEqual({
      status: "completed",
      confirmationId: "mixed",
      items: [
        {
          sourceItemRef: "duplicate-item",
          outcome: "duplicate",
          transactionId: earlierId,
          revisionId: null,
        },
        {
          sourceItemRef: "posted-item",
          outcome: "posted",
          transactionId: expect.any(String),
          revisionId: expect.any(String),
        },
        {
          sourceItemRef: "skipped-item",
          outcome: "skipped",
          transactionId: null,
          revisionId: null,
        },
      ],
    });
    expect(confirmationRow("mixed")).toMatchObject({
      userId: "user-a",
      version: 2,
      status: "completed",
      postedCount: 1,
      duplicateCount: 1,
      skippedCount: 1,
      createdAt: NOW,
      completedAt: NOW,
    });
    const shared = {
      userId: "user-a",
      sourceKind: "manual",
      matchedCandidateRef: null,
      algorithmVersion: 3,
      overrideDigest: null,
      createdAt: NOW,
    };
    expect(auditItems("mixed")).toEqual([
      expect.objectContaining({
        ...shared,
        ordinal: 1,
        sourceItemRef: "duplicate-item",
        decision: "post",
        assessmentStatus: "duplicate",
        reasonCode: "exact_fingerprint",
        matchedTransactionId: earlierId,
        outcome: "duplicate",
        resultTransactionId: null,
        resultRevisionId: null,
        fingerprint: transactionRow(earlierId)!.fingerprint,
      }),
      expect.objectContaining({
        ...shared,
        ordinal: 2,
        sourceItemRef: "posted-item",
        decision: "post",
        assessmentStatus: "unique",
        reasonCode: null,
        matchedTransactionId: null,
        outcome: "posted",
        resultTransactionId: posted.transactionId,
        resultRevisionId: posted.revisionId,
        fingerprint: transactionRow(posted.transactionId!)!.fingerprint,
      }),
      expect.objectContaining({
        ...shared,
        ordinal: 3,
        sourceItemRef: "skipped-item",
        decision: "skip",
        assessmentStatus: "unique",
        reasonCode: null,
        matchedTransactionId: null,
        outcome: "skipped",
        resultTransactionId: null,
        resultRevisionId: null,
      }),
    ]);
    expect(ledger.confirmPosting("user-a", input)).toEqual(result);
  });

  it("links an exact duplicate even when the user chose to skip it", () => {
    const earlier = confirmCompleted(
      "user-a",
      command("earlier", [manualItem("earlier-item")]),
    );

    const result = confirmCompleted(
      "user-a",
      command("skip-duplicate", [manualItem("again", {}, "skip")]),
    );

    expect(result.items).toEqual([
      {
        sourceItemRef: "again",
        outcome: "duplicate",
        transactionId: earlier.items[0]!.transactionId,
        revisionId: null,
      },
    ]);
    expect(confirmationRow("skip-duplicate")).toMatchObject({
      postedCount: 0,
      duplicateCount: 1,
      skippedCount: 0,
    });
  });

  it("writes the posted transaction and its first revision from the candidate and the confirmation", () => {
    const input = command("first-post", [manualItem("only-item")]);

    const result = confirmCompleted("user-a", input);
    const { transactionId, revisionId } = result.items[0]!;
    const confirmation = confirmationRow("first-post")!;
    const transaction = transactionRow(transactionId!)!;

    expect(transaction).toEqual({
      id: transactionId,
      userId: "user-a",
      ...input.items[0]!.candidate.facts,
      createdAt: NOW,
      updatedAt: NOW,
      source: "manual",
      platformTransactionId: null,
      status: null,
      originalFileId: null,
      originalRowData: null,
      importBatchId: null,
      fingerprint: expect.any(String),
      duplicateStatus: "unique",
      recognitionConfidence: null,
      needsReview: false,
      currentRevisionId: revisionId,
      revisionNumber: 1,
      voidedAt: null,
    });
    expect(revisionRow(revisionId!)).toEqual({
      id: revisionId,
      transactionId,
      userId: "user-a",
      revisionNumber: 1,
      kind: "posting",
      factsSnapshot: input.items[0]!.candidate.facts,
      provenanceSnapshot: { kind: "manual" },
      actorUserId: "user-a",
      confirmationRowId: confirmation.id,
      operationId: null,
      commandDigest: confirmation.commandDigest,
      duplicateAssessment: {
        status: "unique",
        fingerprint: transaction.fingerprint,
        reasonCode: null,
        matchedTransactionId: null,
        matchedCandidateRef: null,
        algorithmVersion: 3,
      },
      duplicateOverride: null,
      createdAt: NOW,
    });
  });

  it("posts a Possible Duplicate with its override recorded on the revision and the audit", () => {
    const earlier = confirmCompleted(
      "user-a",
      command("earlier", [manualItem("earlier-item")]),
    );
    const earlierId = earlier.items[0]!.transactionId!;
    const near = manualItem("near-item", {
      description: "Second latte",
      transactionTime: "2026-07-16T04:33:00.000Z",
    });

    const review = confirmNeedsReview("user-a", command("near", [near]));
    const assessment = {
      status: "possible_duplicate",
      fingerprint: expect.any(String),
      reasonCode: "same_amount_merchant_near_time",
      matchedTransactionId: earlierId,
      matchedCandidateRef: null,
      algorithmVersion: 3,
    };
    expect(review.items).toEqual([
      {
        sourceItemRef: "near-item",
        assessment,
        assessmentDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
        validationIssues: [],
      },
    ]);

    const staleOverride = confirmNeedsReview(
      "user-a",
      command("near", [
        { ...near, duplicateOverride: { assessmentDigest: "0".repeat(64) } },
      ], 2),
    );
    expect(staleOverride.items[0]?.assessmentDigest).toBe(
      review.items[0]!.assessmentDigest,
    );

    const override = { assessmentDigest: review.items[0]!.assessmentDigest! };
    const result = confirmCompleted(
      "user-a",
      command("near", [{ ...near, duplicateOverride: override }], 3),
    );
    const { transactionId, revisionId } = result.items[0]!;

    expect(transactionRow(transactionId!)).toMatchObject({
      duplicateStatus: "possible_duplicate",
    });
    expect(revisionRow(revisionId!)).toMatchObject({
      duplicateAssessment: assessment,
      duplicateOverride: override,
    });
    expect(auditItems("near")).toEqual([
      expect.objectContaining({
        assessmentStatus: "possible_duplicate",
        reasonCode: "same_amount_merchant_near_time",
        matchedTransactionId: earlierId,
        overrideDigest: override.assessmentDigest,
        outcome: "posted",
      }),
    ]);
  });

  it("skips a Possible Duplicate without an override and records what it matched", () => {
    const earlier = confirmCompleted(
      "user-a",
      command("earlier", [manualItem("earlier-item")]),
    );

    const result = confirmCompleted(
      "user-a",
      command("near-skip", [
        manualItem(
          "near-item",
          { transactionTime: "2026-07-16T04:35:00.000Z" },
          "skip",
        ),
      ]),
    );

    expect(result.items[0]).toMatchObject({ outcome: "skipped" });
    expect(auditItems("near-skip")).toEqual([
      expect.objectContaining({
        decision: "skip",
        assessmentStatus: "possible_duplicate",
        matchedTransactionId: earlier.items[0]!.transactionId,
        outcome: "skipped",
      }),
    ]);
    expect(ledgerCounts().transactions).toBe(1);
  });

  describe("Confirmation Identity", () => {
    const original = () =>
      command("identity", [
        manualItem("first"),
        manualItem("second", { amountMinor: 1200, merchantName: "Hill Bookshop" }),
      ]);

    it.each<[string, (input: PostingConfirmationCommand) => void]>([
      ["a changed amount", (input) => {
        input.items[1]!.candidate.facts.amountMinor = 1300;
      }],
      ["a changed decision", (input) => {
        input.items[1]!.decision = "skip";
      }],
      ["a new version", (input) => {
        input.identity.version = 2;
      }],
      ["reordered candidates", (input) => {
        input.items.reverse();
      }],
      ["a dropped candidate", (input) => {
        input.items.pop();
      }],
    ])("rejects a retry with %s and posts nothing more", (_, change) => {
      confirmCompleted("user-a", original());
      const before = ledgerCounts();
      const retry = original();
      change(retry);

      expect(rejectionOf(() => ledger.confirmPosting("user-a", retry))).toEqual({
        code: "IDEMPOTENCY_CONFLICT",
        status: 409,
        message: "该确认操作的标识已用于其他候选或决定",
      });
      expect(ledgerCounts()).toEqual(before);
    });

    it("names a rejection by its class for logs that leave out messages", () => {
      confirmCompleted("user-a", original());
      const retry = original();
      retry.identity.version = 2;

      let rejection: unknown;
      try {
        ledger.confirmPosting("user-a", retry);
      } catch (error) {
        rejection = error;
      }

      expect(rejection).toBeInstanceOf(LedgerTransactionError);
      expect((rejection as Error).name).toBe("LedgerTransactionError");
    });

    it("returns the original result for a retry that differs only in key order and normalisation", () => {
      const result = confirmCompleted("user-a", original());
      const [first, second] = original().items;
      const reordered: PostingConfirmationCommand = {
        items: [first!, second!].map((item) => ({
          candidate: {
            provenance: item.candidate.provenance,
            facts: {
              paymentMethod: item.candidate.facts.paymentMethod,
              transactionTime: "2026-07-16T12:30:00+08:00",
              categoryId: item.candidate.facts.categoryId,
              description: ` ${item.candidate.facts.description} `,
              merchantName: item.candidate.facts.merchantName,
              currency: " cny ",
              amountMinor: item.candidate.facts.amountMinor,
              type: item.candidate.facts.type,
            },
          },
          decision: item.decision,
          sourceItemRef: item.sourceItemRef,
        })),
        identity: { version: 1, id: "identity" },
      };

      expect(ledger.confirmPosting("user-a", reordered)).toEqual(result);
      expect(ledgerCounts().transactions).toBe(2);
    });

    it("keeps each user's identities apart", () => {
      const forA = confirmCompleted("user-a", original());
      const forB = original();
      for (const item of forB.items) item.candidate.facts.categoryId = "food-b";

      const result = confirmCompleted("user-b", forB);

      expect(result.items.map((item) => item.outcome)).toEqual(["posted", "posted"]);
      expect(result.items[0]!.transactionId).not.toBe(forA.items[0]!.transactionId);
      expect(transactionRow(result.items[0]!.transactionId!)).toMatchObject({
        userId: "user-b",
      });
    });
  });

  describe("category validation", () => {
    it.each<[string, Partial<Item["candidate"]["facts"]>]>([
      ["no category", { categoryId: null }],
      ["an expense category", { categoryId: "food-a" }],
      ["a category for both kinds", { categoryId: "mixed-a" }],
      ["an income category on income", { type: "income", categoryId: "salary-a" }],
      ["an income category on a refund", { type: "refund", categoryId: "salary-a" }],
    ])("posts a candidate with %s", (_, facts) => {
      const result = confirmCompleted(
        "user-a",
        command("category", [manualItem("item", facts)]),
      );

      expect(transactionRow(result.items[0]!.transactionId!)).toMatchObject(
        facts,
      );
    });

    it.each<[string, Partial<Item["candidate"]["facts"]>]>([
      ["an income category on an expense", { categoryId: "salary-a" }],
      ["an expense category on income", { type: "income", categoryId: "food-a" }],
      ["another user's category", { categoryId: "food-b" }],
      ["a category that does not exist", { categoryId: "missing" }],
    ])("sends a candidate with %s back to review and posts nothing", (_, facts) => {
      const result = confirmNeedsReview(
        "user-a",
        command("category", [
          manualItem("valid-item", {
            amountMinor: 100,
            merchantName: "Corner Bakery",
          }),
          manualItem("invalid-item", facts),
        ]),
      );

      expect(result).toEqual({
        status: "needs_review",
        confirmationId: "category",
        items: [
          {
            sourceItemRef: "invalid-item",
            assessment: null,
            assessmentDigest: null,
            validationIssues: [
              { code: "invalid_category", message: expect.any(String) },
            ],
          },
        ],
      });
      expect(
        localizeServerMessage(
          result.items[0]!.validationIssues[0]!.message,
          "zh",
        ),
      ).toBe("所选分类不存在或不适用于该交易类型");
      expect(ledgerCounts()).toEqual({
        transactions: 0,
        revisions: 0,
        confirmations: 0,
      });
    });

    it("skips a candidate whose category no longer fits without sending it back to review", () => {
      const result = confirmCompleted(
        "user-a",
        command("category-skip", [
          manualItem("skipped-item", { categoryId: "missing" }, "skip"),
          manualItem("posted-item", { amountMinor: 100, merchantName: "Corner Bakery" }),
        ]),
      );

      expect(result.items.map((item) => [item.sourceItemRef, item.outcome])).toEqual([
        ["skipped-item", "skipped"],
        ["posted-item", "posted"],
      ]);
    });
  });
});
