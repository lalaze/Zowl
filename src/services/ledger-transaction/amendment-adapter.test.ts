import path from "node:path";

import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createDatabase } from "@/db/client";
import { categories, merchantCategoryRules, users } from "@/db/schema";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import {
  createLedgerTransactionService,
  LedgerTransactionError,
} from "@/services/ledger-transaction";
import { createTransactionAmendmentAdapter } from "@/services/ledger-transaction/amendment-adapter";
import { createManualPostingAdapter } from "@/services/ledger-transaction/manual-adapter";
import type { TransactionAmendmentInput } from "@/services/transaction-service/schema";

describe("Transaction Amendment adapter", () => {
  let database: ReturnType<typeof createDatabase>;
  let transactionId: string;
  let revisionId: string;

  const form = (
    rest: Partial<TransactionAmendmentInput> = {},
  ): TransactionAmendmentInput => ({
    expectedRevisionId: revisionId,
    operationId: "amend-form-1",
    type: "expense",
    amount: "42.00",
    currency: "CNY",
    merchantName: "Mountain Cafe",
    description: "Latte and cake",
    categoryId: "food-a",
    transactionTime: "2026-07-16T04:30:00.000Z",
    paymentMethod: "Alipay balance",
    learnCategoryRule: false,
    ...rest,
  });

  function rejectionOf(input: TransactionAmendmentInput) {
    try {
      createTransactionAmendmentAdapter(database.db).amend(
        "user-a",
        transactionId,
        input,
      );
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

  beforeEach(() => {
    database = createDatabase(":memory:");
    migrate(database.db, {
      migrationsFolder: path.resolve(process.cwd(), "drizzle"),
    });
    const now = "2026-07-16T00:00:00.000Z";
    database.db
      .insert(users)
      .values({
        id: "user-a",
        email: "a@example.com",
        passwordHash: "test",
        displayName: "A",
        timezone: "Asia/Shanghai",
        createdAt: now,
        updatedAt: now,
      })
      .run();
    database.db
      .insert(categories)
      .values({
        id: "food-a",
        userId: "user-a",
        name: "Food",
        kind: "expense",
        isSystem: true,
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const posted = createManualPostingAdapter(database.db).confirm("user-a", {
      confirmation: { id: "manual-form-1", version: 1 },
      type: "expense",
      amount: "35.80",
      currency: "CNY",
      merchantName: "Mountain Cafe",
      description: "Latte",
      categoryId: "food-a",
      transactionTime: "2026-07-16T04:30:00.000Z",
      paymentMethod: "Alipay balance",
    });
    if (posted.status !== "completed") throw new Error("expected completed");
    transactionId = posted.transaction.id;
    revisionId = posted.outcome.revisionId!;
  });

  afterEach(() => database.sqlite.close());

  it("converts the form amount and returns the amended Transaction", () => {
    const adapter = createTransactionAmendmentAdapter(database.db);

    const result = adapter.amend("user-a", transactionId, form({ currency: "cny" }));

    expect(result).toMatchObject({
      status: "completed",
      transactionId,
      revisionNumber: 2,
      transaction: {
        id: transactionId,
        amountMinor: 4200,
        amount: "42.00",
        currency: "CNY",
        description: "Latte and cake",
      },
    });
  });

  it("passes the category rule choice to the ledger", () => {
    createTransactionAmendmentAdapter(database.db).amend(
      "user-a",
      transactionId,
      form({ learnCategoryRule: true }),
    );

    expect(database.db.select().from(merchantCategoryRules).all()).toEqual([
      expect.objectContaining({
        categoryId: "food-a",
        normalizedMerchantName: "mountain cafe",
      }),
    ]);
  });

  it("returns a revision conflict without a transaction", () => {
    const adapter = createTransactionAmendmentAdapter(database.db);
    const first = adapter.amend("user-a", transactionId, form());
    if (first.status !== "completed") throw new Error("expected completed");

    expect(
      adapter.amend(
        "user-a",
        transactionId,
        form({ operationId: "amend-form-2", amount: "43.00" }),
      ),
    ).toEqual({
      status: "revision_conflict",
      transactionId,
      currentRevisionId: first.revisionId,
    });
  });

  it("asks for review of a Possible Duplicate and amends it with the override", () => {
    const adapter = createTransactionAmendmentAdapter(database.db);
    const other = createManualPostingAdapter(database.db).confirm("user-a", {
      confirmation: { id: "manual-form-2", version: 1 },
      type: "expense",
      amount: "42.00",
      currency: "CNY",
      merchantName: "Mountain Cafe",
      description: "Cake",
      categoryId: "food-a",
      transactionTime: "2026-07-16T04:33:00.000Z",
      paymentMethod: null,
    });
    if (other.status !== "completed") throw new Error("expected completed");

    const review = adapter.amend("user-a", transactionId, form());
    if (review.status !== "needs_review") throw new Error("expected review");
    expect(review.assessment).toMatchObject({
      status: "possible_duplicate",
      matchedTransactionId: other.transaction.id,
    });

    expect(
      adapter.amend(
        "user-a",
        transactionId,
        form({
          operationId: "amend-form-2",
          duplicateOverride: { assessmentDigest: review.assessmentDigest },
        }),
      ),
    ).toMatchObject({
      status: "completed",
      transaction: { amountMinor: 4200, duplicateStatus: "possible_duplicate" },
    });
  });

  it("reports a retried amendment of a transaction voided since as not found", () => {
    const adapter = createTransactionAmendmentAdapter(database.db);
    const amended = adapter.amend("user-a", transactionId, form());
    if (amended.status !== "completed") throw new Error("expected completed");
    createLedgerTransactionService(database.db).voidTransaction("user-a", {
      operationId: "void-1",
      targets: [{ transactionId, expectedRevisionId: amended.revisionId }],
    });

    expect(rejectionOf(form())).toEqual({
      code: "TRANSACTION_NOT_FOUND",
      status: 404,
      message: "交易不存在",
    });
  });

  it.each<[string, string]>([
    ["4.2.0", "金额格式不正确"],
    ["9999999999999999999999", "金额超出支持范围"],
  ])("rejects the amount %s", (amount, message) => {
    expect(rejectionOf(form({ amount }))).toEqual({
      code: "INVALID_AMOUNT",
      status: 422,
      message,
    });
  });
});
