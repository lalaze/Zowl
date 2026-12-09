import path from "node:path";

import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createDatabase } from "@/db/client";
import { categories, users } from "@/db/schema";
import {
  createLedgerTransactionService,
  type PostingConfirmationCommand,
} from "@/services/ledger-transaction";

type Item = PostingConfirmationCommand["items"][number];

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

  beforeEach(() => {
    database = createDatabase(":memory:");
    migrate(database.db, {
      migrationsFolder: path.resolve(process.cwd(), "drizzle"),
    });
    const seededAt = "2026-07-16T00:00:00.000Z";
    database.db
      .insert(users)
      .values({
        id: "user-a",
        email: "user-a@example.com",
        passwordHash: "test",
        displayName: "A",
        timezone: "Asia/Shanghai",
        createdAt: seededAt,
        updatedAt: seededAt,
      })
      .run();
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

  afterEach(() => database.sqlite.close());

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
});
