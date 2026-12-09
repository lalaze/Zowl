import { createHash } from "node:crypto";
import path from "node:path";

import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

import { createDatabase } from "@/db/client";
import { categories, transactionRevisions, transactions, users } from "@/db/schema";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import {
  createLedgerTransactionService,
  LedgerTransactionError,
  type LedgerFacts,
  type TransactionVoidCommand,
} from "@/services/ledger-transaction";

const POSTED_AT = "2026-07-20T08:00:00.000Z";
const VOIDED_AT = "2026-07-22T11:15:00.000Z";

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

type Posted = { transactionId: string; expectedRevisionId: string };

describe("Transaction Voiding", () => {
  let database: ReturnType<typeof createDatabase>;
  let ledger: ReturnType<typeof createLedgerTransactionService>;
  let confirmations = 0;

  function post(facts: LedgerFacts, userId = "user-a"): Posted {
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
      expectedRevisionId: outcome.revisionId!,
    };
  }

  function voidCompleted(userId: string, command: TransactionVoidCommand) {
    const outcome = ledger.voidTransaction(userId, command);
    if (outcome.status !== "completed") {
      throw new Error(`expected completed void, got ${outcome.status}`);
    }
    return outcome;
  }

  function rejectionOf(userId: string, command: TransactionVoidCommand) {
    try {
      ledger.voidTransaction(userId, command);
    } catch (error) {
      if (!(error instanceof LedgerTransactionError)) throw error;
      return {
        code: error.code,
        status: error.status,
        message: localizeServerMessage(error.message, "zh"),
      };
    }
    throw new Error("expected the void to be rejected");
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

  function voidedIds() {
    return database.db
      .select({ id: transactions.id, voidedAt: transactions.voidedAt })
      .from(transactions)
      .all()
      .filter((row) => row.voidedAt !== null)
      .map((row) => row.id);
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
      .values({
        id: "food-a",
        userId: "user-a",
        name: "Food",
        kind: "expense",
        isSystem: false,
        sortOrder: 0,
        createdAt: seededAt,
        updatedAt: seededAt,
      })
      .run();
    ledger = createLedgerTransactionService(database.db);
  });

  afterEach(() => {
    database.sqlite.close();
    vi.useRealTimers();
  });

  it("appends a terminal revision holding the amended facts and the original provenance", () => {
    const posted = post(latte);
    const amended = ledger.amendTransaction("user-a", {
      transactionId: posted.transactionId,
      expectedRevisionId: posted.expectedRevisionId,
      operationId: "amend-1",
      facts: { ...latte, amountMinor: 3900 },
      learnCategoryRule: false,
    });
    if (amended.status !== "completed") throw new Error("expected amendment");
    const before = transactionRow(posted.transactionId)!;
    vi.setSystemTime(new Date(VOIDED_AT));

    const outcome = voidCompleted("user-a", {
      operationId: "void-1",
      targets: [
        { transactionId: posted.transactionId, expectedRevisionId: amended.revisionId },
      ],
    });

    expect(outcome).toEqual({
      status: "completed",
      operationId: "void-1",
      targets: [
        {
          transactionId: posted.transactionId,
          revisionId: expect.any(String),
          revisionNumber: 3,
        },
      ],
    });
    const revisionId = outcome.targets[0]!.revisionId;
    expect(transactionRow(posted.transactionId)).toEqual({
      ...before,
      voidedAt: VOIDED_AT,
      currentRevisionId: revisionId,
      revisionNumber: 3,
      updatedAt: VOIDED_AT,
    });
    expect(revisionsOf(posted.transactionId)[2]).toEqual({
      id: revisionId,
      transactionId: posted.transactionId,
      userId: "user-a",
      revisionNumber: 3,
      kind: "voiding",
      factsSnapshot: { ...latte, amountMinor: 3900 },
      provenanceSnapshot: { kind: "manual" },
      actorUserId: "user-a",
      confirmationRowId: null,
      operationId: "void-1",
      commandDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      duplicateAssessment: null,
      duplicateOverride: null,
      createdAt: VOIDED_AT,
    });
  });

  it("voids every target of a batch and replays the batch with the same targets", () => {
    const first = post(latte);
    const second = post(books);
    const command = { operationId: "void-batch", targets: [second, first] };

    const outcome = voidCompleted("user-a", command);

    expect(outcome.targets.map((target) => target.transactionId)).toEqual([
      second.transactionId,
      first.transactionId,
    ]);
    expect(voidedIds().sort()).toEqual(
      [first.transactionId, second.transactionId].sort(),
    );
    const [secondVoid] = revisionsOf(second.transactionId).slice(-1);
    const [firstVoid] = revisionsOf(first.transactionId).slice(-1);
    expect(secondVoid).toMatchObject({ kind: "voiding", operationId: "void-batch" });
    expect(firstVoid).toMatchObject({
      kind: "voiding",
      operationId: null,
      commandDigest: secondVoid!.commandDigest,
    });

    expect(ledger.voidTransaction("user-a", command)).toEqual(outcome);
    expect(revisionsOf(first.transactionId)).toHaveLength(2);
    expect(revisionsOf(second.transactionId)).toHaveLength(2);
  });

  it("records the SHA-256 of the canonical command so a retry after a release still replays", () => {
    const first = post(latte);
    const second = post(books);
    const target = (posted: Posted) =>
      `{"expectedRevisionId":"${posted.expectedRevisionId}","transactionId":"${posted.transactionId}"}`;

    voidCompleted("user-a", { operationId: "void-batch", targets: [first, second] });

    expect(revisionsOf(first.transactionId)[1]?.commandDigest).toBe(
      createHash("sha256")
        .update(`{"operationId":"void-batch","targets":[${target(first)},${target(second)}]}`)
        .digest("hex"),
    );
  });

  it("reports an incomplete record when a replayed batch has lost a target's revision", () => {
    const first = post(latte);
    const second = post(books);
    const command = { operationId: "void-batch", targets: [first, second] };
    voidCompleted("user-a", command);
    database.db
      .delete(transactions)
      .where(eq(transactions.id, second.transactionId))
      .run();

    expect(rejectionOf("user-a", command)).toEqual({
      code: "INCOMPLETE_OPERATION",
      status: 409,
      message: "作废操作记录不完整",
    });
  });

  describe("operation identity", () => {
    it("rejects a reused operation id bound to other targets", () => {
      const first = post(latte);
      const second = post(books);
      voidCompleted("user-a", { operationId: "void-1", targets: [first] });

      expect(
        rejectionOf("user-a", { operationId: "void-1", targets: [second] }),
      ).toEqual({
        code: "IDEMPOTENCY_CONFLICT",
        status: 409,
        message: "该作废操作的标识已用于其他请求",
      });
      expect(voidedIds()).toEqual([first.transactionId]);
    });

    it("rejects an operation id already used to amend a transaction", () => {
      const amended = post(books);
      ledger.amendTransaction("user-a", {
        transactionId: amended.transactionId,
        expectedRevisionId: amended.expectedRevisionId,
        operationId: "shared-operation",
        facts: { ...books, amountMinor: 7300 },
        learnCategoryRule: false,
      });
      const posted = post(latte);

      expect(
        rejectionOf("user-a", { operationId: "shared-operation", targets: [posted] }),
      ).toMatchObject({ code: "IDEMPOTENCY_CONFLICT", status: 409 });
      expect(voidedIds()).toEqual([]);
    });

    it("keeps each user's operation ids apart", () => {
      voidCompleted("user-a", { operationId: "void-1", targets: [post(latte)] });
      const ofB = post({ ...books, categoryId: null }, "user-b");

      const outcome = voidCompleted("user-b", { operationId: "void-1", targets: [ofB] });

      expect(outcome.targets).toEqual([
        expect.objectContaining({ transactionId: ofB.transactionId, revisionNumber: 2 }),
      ]);
    });
  });

  describe("rejections leave every target active", () => {
    it.each<[string, (posted: Posted) => Posted, string]>([
      ["does not exist", (posted) => ({ ...posted, transactionId: "missing" }), "user-a"],
      ["belongs to another user", (posted) => posted, "user-b"],
    ])("rejects a target that %s", (_, target, userId) => {
      const first = post(books);
      const posted = post(latte);

      expect(
        rejectionOf(userId, {
          operationId: "void-1",
          targets: [first, target(posted)],
        }),
      ).toEqual({ code: "TRANSACTION_NOT_FOUND", status: 404, message: "交易不存在" });
      expect(voidedIds()).toEqual([]);
    });

    it("rejects a target that is already voided", () => {
      const posted = post(latte);
      const voided = voidCompleted("user-a", { operationId: "void-1", targets: [posted] });
      const other = post(books);

      expect(
        rejectionOf("user-a", {
          operationId: "void-2",
          targets: [
            other,
            {
              transactionId: posted.transactionId,
              expectedRevisionId: voided.targets[0]!.revisionId,
            },
          ],
        }),
      ).toEqual({ code: "TRANSACTION_VOIDED", status: 409, message: "交易已作废" });
      expect(voidedIds()).toEqual([posted.transactionId]);
    });

    it("rejects a current revision that belongs to another transaction", () => {
      const other = post(books);
      const posted = post(latte);
      database.db
        .update(transactions)
        .set({ currentRevisionId: other.expectedRevisionId })
        .where(eq(transactions.id, posted.transactionId))
        .run();

      expect(
        rejectionOf("user-a", {
          operationId: "void-1",
          targets: [
            { transactionId: posted.transactionId, expectedRevisionId: other.expectedRevisionId },
          ],
        }),
      ).toEqual({ code: "REVISION_NOT_FOUND", status: 409, message: "交易版本不存在" });
      expect(voidedIds()).toEqual([]);
    });

    it("rejects a command naming the same transaction twice", () => {
      const posted = post(latte);

      expect(() =>
        ledger.voidTransaction("user-a", {
          operationId: "void-1",
          targets: [posted, posted],
        }),
      ).toThrow(ZodError);
      expect(voidedIds()).toEqual([]);
    });
  });
});
