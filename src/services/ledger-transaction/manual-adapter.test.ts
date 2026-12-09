import path from "node:path";

import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createDatabase } from "@/db/client";
import { categories, transactionRevisions, users } from "@/db/schema";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import {
  createLedgerTransactionService,
  LedgerTransactionError,
} from "@/services/ledger-transaction";
import {
  createManualPostingAdapter,
  type ManualPostingInput,
} from "@/services/ledger-transaction/manual-adapter";

describe("manual Ledger Posting adapter", () => {
  let database: ReturnType<typeof createDatabase>;

  const form = (
    confirmationId: string,
    rest: Partial<ManualPostingInput> = {},
  ): ManualPostingInput => ({
    confirmation: { id: confirmationId, version: 1 },
    type: "expense",
    amount: "35.80",
    currency: "CNY",
    merchantName: "Mountain Cafe",
    description: "Latte",
    categoryId: "food-a",
    transactionTime: "2026-07-16T04:30:00.000Z",
    paymentMethod: "Alipay balance",
    ...rest,
  });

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
  });

  afterEach(() => database.sqlite.close());

  it("converts the form amount into a canonical manual candidate and returns the posted Transaction", () => {
    const adapter = createManualPostingAdapter(database.db);

    const result = adapter.confirm("user-a", {
      confirmation: { id: "manual-form-1", version: 1 },
      type: "expense",
      amount: "35.80",
      currency: "cny",
      merchantName: "Mountain Cafe",
      description: "Latte",
      categoryId: "food-a",
      transactionTime: "2026-07-16T04:30:00.000Z",
      paymentMethod: "Alipay balance",
    });

    expect(result).toMatchObject({
      status: "completed",
      confirmationId: "manual-form-1",
      transaction: {
        amountMinor: 3580,
        amount: "35.80",
        source: "manual",
      },
    });
    expect(database.db.select().from(transactionRevisions).all()).toHaveLength(
      1,
    );
  });

  it("posts each confirmation of the form as its own transaction", () => {
    const adapter = createManualPostingAdapter(database.db);

    const first = adapter.confirm("user-a", form("manual-form-1"));
    const second = adapter.confirm(
      "user-a",
      form("manual-form-2", { amount: "12.50", merchantName: "Hill Bookshop" }),
    );

    expect(first).toMatchObject({
      status: "completed",
      outcome: { outcome: "posted" },
      transaction: { amountMinor: 3580, merchantName: "Mountain Cafe" },
    });
    expect(second).toMatchObject({
      status: "completed",
      confirmationId: "manual-form-2",
      outcome: { outcome: "posted" },
      transaction: { amountMinor: 1250, merchantName: "Hill Bookshop" },
    });
    expect(adapter.confirm("user-a", form("manual-form-1"))).toEqual(first);
  });

  it("treats a confirmation id with stray whitespace as the same confirmation", () => {
    const adapter = createManualPostingAdapter(database.db);

    const result = adapter.confirm("user-a", form(" manual-form-1 "));

    expect(result).toMatchObject({
      status: "completed",
      confirmationId: "manual-form-1",
    });
    expect(adapter.confirm("user-a", form("manual-form-1"))).toEqual(result);
  });

  it("returns the existing transaction for an exact duplicate", () => {
    const adapter = createManualPostingAdapter(database.db);
    const first = adapter.confirm("user-a", form("manual-form-1"));
    if (first.status !== "completed") throw new Error("expected completed");

    expect(adapter.confirm("user-a", form("manual-form-2"))).toMatchObject({
      status: "completed",
      outcome: { outcome: "duplicate", transactionId: first.transaction.id },
      transaction: { id: first.transaction.id },
    });
  });

  it("asks for review of a Possible Duplicate and posts it with the override", () => {
    const adapter = createManualPostingAdapter(database.db);
    adapter.confirm("user-a", form("manual-form-1"));
    const near = form("manual-form-2", {
      description: "Second latte",
      transactionTime: "2026-07-16T04:33:00.000Z",
    });

    const review = adapter.confirm("user-a", near);
    if (review.status !== "needs_review") throw new Error("expected review");
    expect(review.items).toEqual([
      expect.objectContaining({
        assessment: expect.objectContaining({ status: "possible_duplicate" }),
      }),
    ]);

    expect(
      adapter.confirm("user-a", {
        ...near,
        confirmation: { id: "manual-form-2", version: 2 },
        duplicateOverride: { assessmentDigest: review.items[0]!.assessmentDigest! },
      }),
    ).toMatchObject({
      status: "completed",
      outcome: { outcome: "posted" },
      transaction: { description: "Second latte" },
    });
  });

  it("reports the result missing when a retried confirmation's transaction was voided", () => {
    const adapter = createManualPostingAdapter(database.db);
    const posted = adapter.confirm("user-a", form("manual-form-1"));
    if (posted.status !== "completed") throw new Error("expected completed");
    createLedgerTransactionService(database.db).voidTransaction("user-a", {
      operationId: "void-1",
      targets: [
        {
          transactionId: posted.transaction.id,
          expectedRevisionId: posted.outcome.revisionId!,
        },
      ],
    });

    let rejection: unknown;
    try {
      adapter.confirm("user-a", form("manual-form-1"));
    } catch (error) {
      rejection = error;
    }

    expect(rejection).toBeInstanceOf(LedgerTransactionError);
    const error = rejection as LedgerTransactionError;
    expect({
      code: error.code,
      status: error.status,
      message: localizeServerMessage(error.message, "zh"),
    }).toEqual({
      code: "CONFIRMATION_RESULT_MISSING",
      status: 500,
      message: "已确认，但未找到对应的交易",
    });
  });

  it.each<[string, string]>([
    ["abc", "金额格式不正确"],
    ["1.234", "金额格式不正确"],
    ["9999999999999999999999", "金额超出支持范围"],
  ])("rejects the amount %s", (amount, message) => {
    const adapter = createManualPostingAdapter(database.db);

    let rejection: unknown;
    try {
      adapter.confirm("user-a", form("manual-form-1", { amount }));
    } catch (error) {
      rejection = error;
    }

    expect(rejection).toBeInstanceOf(LedgerTransactionError);
    const error = rejection as LedgerTransactionError;
    expect({
      code: error.code,
      status: error.status,
      message: localizeServerMessage(error.message, "zh"),
    }).toEqual({ code: "INVALID_AMOUNT", status: 422, message });
    expect(database.db.select().from(transactionRevisions).all()).toEqual([]);
  });
});
