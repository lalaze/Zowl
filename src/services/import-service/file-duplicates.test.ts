import { and, eq, isNotNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { categories, importBatches, importItems, transactions } from "@/db/schema";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import { createLocalFileStorage } from "@/services/file-storage-service";
import { createImportService } from "@/services/import-service";
import type {
  ImportDecision,
  NormalizedImportTransaction,
} from "@/services/import-service/types";
import {
  insertTransaction,
  refusal,
  stageRows,
  useTemporaryStorage,
  validRow,
} from "@/services/import-service/test-support";
import { createTestDatabase, insertCategory, insertUser, type TestDatabase } from "@/test/database";

const userId = "file-duplicates-user";

describe("possible duplicates inside one statement", () => {
  let database: TestDatabase;
  let removeStorage: () => Promise<void>;
  let service: ReturnType<typeof createImportService>;

  beforeEach(async () => {
    database = createTestDatabase();
    insertUser(database.db, { id: userId });
    insertCategory(database.db, { id: "food", userId, name: "Food", kind: "expense", isSystem: true });
    insertCategory(database.db, { id: "other", userId, name: "Other", kind: "both", isSystem: true, sortOrder: 1 });
    removeStorage = await useTemporaryStorage();
    service = createImportService(database.db, createLocalFileStorage(database.db));
  });

  afterEach(async () => {
    database.sqlite.close();
    await removeStorage();
  });

  /** A payment of 18.00 at Cedar Coffee, `clock` after 09:00 local time. */
  const coffee = (id: string, clock: string, merchant = "Cedar Coffee") =>
    validRow(id, `2026-07-16 09:${clock}`, merchant, "18.00");

  async function stage(rows: string[]) {
    const { batchId, items } = await stageRows(service, userId, rows);
    const idOf = (row: number) => items[row]!.id;
    return {
      batchId,
      decide: (row: number, decision: "skip" | "import" | "import_anyway") =>
        service.setItemDecision(userId, batchId, idOf(row), decision),
      edit: (
        row: number,
        changes: Partial<NormalizedImportTransaction>,
        decision: ImportDecision = "import",
      ) => {
        const data = {
          ...(service.getReview(userId, batchId, { pageSize: 100 }).items[row]!
            .normalizedData as NormalizedImportTransaction),
          ...changes,
        };
        return service.updateItem(userId, batchId, idOf(row), {
          type: data.type!,
          amount: data.amount,
          currency: data.currency,
          merchantName: data.merchantName,
          description: data.description,
          categoryId: null,
          transactionTime: data.transactionTime!,
          paymentMethod: data.paymentMethod,
          platformTransactionId: data.platformTransactionId,
          status: data.status,
          decision,
        });
      },
      /** Each row as [duplicate status, decision, index of the row it matches]. */
      rows: () => {
        const current = service.getReview(userId, batchId, { pageSize: 100 }).items;
        return current.map((item) => {
          const matched = item.warnings.find((warning) => warning.code === "DUPLICATE_MATCH");
          return [
            item.duplicateStatus,
            item.decision,
            matched?.matchedItemId
              ? current.findIndex((other) => other.id === matched.matchedItemId)
              : null,
          ];
        });
      },
      confirm: () => service.confirm(userId, batchId).batch,
      refused: () => refusal(() => service.confirm(userId, batchId)).code,
    };
  }

  function postedPlatformIds() {
    return database.db
      .select({ id: transactions.platformTransactionId })
      .from(transactions)
      .where(and(eq(transactions.userId, userId), isNotNull(transactions.importBatchId)))
      .all()
      .map((row) => row.id)
      .sort();
  }

  function postNearby(id: string, time: string, updatedAt = "2026-07-17T00:00:00.000Z") {
    insertTransaction(database.db, userId, id, {
      source: "manual",
      amountMinor: 1_800,
      merchantName: "Cedar Coffee",
      transactionTime: time,
    });
    database.db.update(transactions).set({ updatedAt }).where(eq(transactions.id, id)).run();
  }

  /** Puts a batch in the state it had before uploads compared rows with each other. */
  function forgetFileMatches(batchId: string) {
    database.db
      .update(importItems)
      .set({
        duplicateStatus: "unique",
        duplicateTransactionId: null,
        duplicateAssessmentDigest: null,
        warnings: [],
        decision: "import",
      })
      .where(
        and(
          eq(importItems.batchId, batchId),
          eq(importItems.duplicateStatus, "possible_duplicate"),
        ),
      )
      .run();
  }

  const unique = ["unique", "import", null];
  const skipped = ["unique", "skip", null];
  const pending = (row: number) => ["possible_duplicate", "pending", row];
  const kept = (row: number) => ["possible_duplicate", "import_anyway", row];

  describe("upload", () => {
    it("lists every row that is close to an earlier row", async () => {
      const file = await stage([
        coffee("A", "00:00"),
        coffee("B", "01:00"),
        validRow("LUNCH", "2026-07-16 09:01:00", "Pine Diner", "42.00"),
        coffee("C", "02:00"),
        coffee("D", "03:00"),
      ]);

      expect(file.rows()).toEqual([unique, pending(0), unique, pending(1), pending(3)]);
      const review = service.getReview(userId, file.batchId, { filter: "pending" });
      expect(review.issueCounts.unresolvedDuplicate).toBe(3);
      expect(review.items[0]!.warnings).toEqual([
        {
          code: "DUPLICATE_MATCH",
          message: "May match batch row 3 as the same transaction",
          matchedItemId: expect.any(String),
          matchedRowNumber: 3,
        },
      ]);
      expect(service.getNextUnresolvedDuplicate(userId, file.batchId)).toMatchObject({
        item: { rowNumber: 4 },
        matchedItem: { rowNumber: 3 },
      });
      expect(file.refused()).toBe("UNRESOLVED_DUPLICATES");
    });

    it("matches rows exactly five minutes apart and not a second more", async () => {
      const file = await stage([
        coffee("A", "00:00"),
        coffee("B", "05:00"),
        coffee("C", "10:01"),
      ]);
      expect(file.rows()).toEqual([unique, pending(0), unique]);
    });

    it("matches neighbours in a chain whose ends are too far apart", async () => {
      const file = await stage([
        coffee("A", "00:00"),
        coffee("B", "04:00"),
        coffee("C", "08:00"),
      ]);
      expect(file.rows()).toEqual([unique, pending(0), pending(1)]);

      file.decide(1, "skip");
      expect(file.rows()).toEqual([unique, ["possible_duplicate", "skip", 0], unique]);
      file.confirm();
      expect(postedPlatformIds()).toEqual(["A", "C"]);
    });

    it("matches rows in any time order", async () => {
      const file = await stage([
        coffee("A", "09:00"),
        coffee("B", "05:00"),
        coffee("C", "01:00"),
      ]);
      expect(file.rows()).toEqual([unique, pending(0), pending(1)]);
    });

    it("asks about a row without a merchant within 30 seconds of any same amount", async () => {
      const file = await stage([
        coffee("A", "00:00"),
        coffee("B", "00:30", ""),
        coffee("C", "01:01", "Pine Diner"),
      ]);
      expect(file.rows().map(([status, , row]) => [status, row])).toEqual([
        ["unique", null],
        ["possible_duplicate", 0],
        ["unique", null],
      ]);
    });

    it("does not match against rows that will not be posted", async () => {
      const file = await stage([
        "CLOSED,2026-07-16 09:00:00,Cedar Coffee,Item,18.00,Expense,Transaction closed,Alipay balance",
        "BROKEN,2026-07-16 09:00:10,Cedar Coffee,Item,18.00,Unknown,Transaction successful,Alipay balance",
        coffee("A", "01:00"),
        coffee("A", "03:00"),
        coffee("B", "06:30"),
      ]);
      expect(file.rows().slice(2)).toEqual([unique, ["duplicate", "skip", 2], unique]);
    });

    it("applies the same comparison after the columns are mapped again", async () => {
      const { batchId } = await service.upload(
        userId,
        new File(
          [
            [
              "Date,Amount,Type,Shop,Note",
              "2026-07-16 09:00:00,18.00,Expense,Cedar Coffee,Pine Diner",
              "2026-07-16 09:02:00,18.00,Expense,Cedar Coffee,Harbor Bakery",
            ].join("\n"),
          ],
          "bank.csv",
          { type: "text/csv" },
        ),
      );
      const statuses = () =>
        service.getReview(userId, batchId).items.map((item) => item.duplicateStatus);
      const mapping = { transactionTime: "Date", amount: "Amount", type: "Type" };

      await service.updateMapping(userId, batchId, { ...mapping, merchantName: "Note" });
      expect(statuses()).toEqual(["unique", "unique"]);
      await service.updateMapping(userId, batchId, { ...mapping, merchantName: "Shop" });
      expect(statuses()).toEqual(["unique", "possible_duplicate"]);
    });
  });

  describe("confirmation", () => {
    it("posts every kept row without asking again", async () => {
      const file = await stage([
        coffee("A", "00:00"),
        coffee("B", "01:00"),
        coffee("C", "02:00"),
        coffee("D", "03:00"),
      ]);
      for (const row of [1, 2, 3]) file.decide(row, "import_anyway");

      expect(file.confirm()).toMatchObject({ status: "completed", createdCount: 4 });
      expect(postedPlatformIds()).toEqual(["A", "B", "C", "D"]);
    });

    it.each([
      ["the first row is skipped", 0, "skip", ["B", "C"]],
      ["the second row is skipped", 1, "skip", ["A", "C"]],
      ["the first row is edited away", 0, "edit", ["A", "B", "C"]],
      ["the second row is edited away", 1, "edit", ["A", "B", "C"]],
    ] as const)("does not ask again about a kept row when %s", async (_, row, action, posted) => {
      const file = await stage([
        coffee("A", "00:00"),
        coffee("B", "01:00"),
        coffee("C", "02:00"),
      ]);
      file.decide(1, "import_anyway");
      file.decide(2, "import_anyway");

      if (action === "skip") file.decide(row, "skip");
      else file.edit(row, { amount: "99.00" });

      expect(file.rows()[2]![1]).toBe("import_anyway");
      expect(file.confirm().status).toBe("completed");
      expect(postedPlatformIds()).toEqual(posted);
    });

    it("asks again when a kept row matches a transaction posted after the decision", async () => {
      const file = await stage([coffee("A", "00:00"), coffee("B", "04:00")]);
      file.decide(1, "import_anyway");
      postNearby("posted-later", "2026-07-16T01:08:00.000Z");

      expect(file.refused()).toBe("UNRESOLVED_DUPLICATES");
      expect(service.getReview(userId, file.batchId).items[1]).toMatchObject({
        decision: "pending",
        duplicateTransactionId: "posted-later",
      });
      expect(postedPlatformIds()).toEqual([]);

      file.decide(1, "import_anyway");
      file.confirm();
      expect(postedPlatformIds()).toEqual(["A", "B"]);
    });

    it("asks again when a second transaction is posted near a row kept despite the first", async () => {
      postNearby("seen", "2026-07-16T00:59:00.000Z");
      const file = await stage([coffee("A", "00:00")]);
      file.decide(0, "import_anyway");
      postNearby("unseen", "2026-07-16T01:01:00.000Z", "2026-07-18T00:00:00.000Z");

      expect(file.refused()).toBe("UNRESOLVED_DUPLICATES");
      expect(service.getReview(userId, file.batchId).items[0]).toMatchObject({
        decision: "pending",
        duplicateTransactionId: "unseen",
      });
    });

    it("asks again about a kept row that became a copy when a transaction is posted nearby", async () => {
      const file = await stage([coffee("A", "00:00"), coffee("B", "01:00")]);
      file.decide(1, "import_anyway");
      file.edit(0, { transactionTime: "2026-07-16T01:01:00.000Z" });
      postNearby("posted-later", "2026-07-16T01:03:00.000Z");

      expect(file.refused()).toBe("UNRESOLVED_DUPLICATES");
      for (const item of service.getReview(userId, file.batchId).items) {
        expect(item).toMatchObject({
          decision: "pending",
          duplicateTransactionId: "posted-later",
        });
      }
    });

    it("keeps a decision about a posted transaction while another row passes through as a copy", async () => {
      postNearby("seen", "2026-07-16T01:03:00.000Z");
      const file = await stage([coffee("A", "00:00"), coffee("B", "01:00")]);
      file.decide(1, "import_anyway");
      file.edit(0, { transactionTime: "2026-07-16T01:01:00.000Z" });
      file.edit(0, { transactionTime: "2026-07-16T01:00:00.000Z" });
      expect(file.rows()[1]).toEqual(["possible_duplicate", "import_anyway", null]);
    });

    it("reports every unresolved row in one attempt", async () => {
      const file = await stage([
        coffee("A", "00:00"),
        coffee("B", "01:00"),
        coffee("C", "02:00"),
        validRow("BOOK", "2026-07-16 12:00:00", "Maple Bookshop", "25.00"),
      ]);
      forgetFileMatches(file.batchId);
      insertTransaction(database.db, userId, "posted-book", {
        source: "manual",
        amountMinor: 2_500,
        merchantName: "Maple Bookshop",
        transactionTime: "2026-07-16T04:01:00.000Z",
      });

      expect(file.refused()).toBe("UNRESOLVED_DUPLICATES");
      expect(file.rows()).toEqual([
        unique,
        pending(0),
        pending(1),
        ["possible_duplicate", "pending", null],
      ]);
      expect(postedPlatformIds()).toEqual([]);

      for (const row of [1, 2, 3]) file.decide(row, "import_anyway");
      expect(file.confirm()).toMatchObject({ status: "completed", createdCount: 4 });
    });

    it("reports possible duplicates together with a category that no longer fits", async () => {
      const file = await stage([
        validRow("LUNCH", "2026-07-16 12:00:00", "Pine Diner", "42.00"),
        coffee("A", "00:00"),
        coffee("B", "01:00"),
      ]);
      forgetFileMatches(file.batchId);
      const lunch = service.getReview(userId, file.batchId).items[0]!;
      insertCategory(database.db, { id: "hobby", userId, name: "Hobby", kind: "expense", sortOrder: 2 });
      database.db
        .update(importItems)
        .set({ normalizedData: { ...lunch.normalizedData, categoryId: "hobby" } })
        .where(eq(importItems.id, lunch.id))
        .run();
      database.db.update(categories).set({ kind: "income" }).where(eq(categories.id, "hobby")).run();

      expect(file.refused()).toBe("UNRESOLVED_INVALID_ITEMS");
      expect(service.getReview(userId, file.batchId).issueCounts).toMatchObject({
        unresolvedInvalid: 1,
        unresolvedDuplicate: 1,
      });
      expect(file.rows()[2]).toEqual(pending(1));
    });

    it("finds the same matches as the upload", async () => {
      let state = 20260716;
      const random = (limit: number) => {
        state = (state * 48_271) % 2_147_483_647;
        return state % limit;
      };
      postNearby("posted", "2026-07-16T01:20:00.000Z");
      const file = await stage(
        Array.from({ length: 90 }, (_, index) =>
          validRow(
            `R${String(index).padStart(2, "0")}`,
            `2026-07-16 09:${String(random(60)).padStart(2, "0")}:${String(random(60)).padStart(2, "0")}`,
            ["Cedar Coffee", "cedar coffee!", "Pine Diner", ""][random(4)]!,
            ["18.00", "18.00", "25.00"][random(3)]!,
          ),
        ),
      );
      const matches = () =>
        service
          .getReview(userId, file.batchId, { pageSize: 100 })
          .items.map((item) => [
            item.rowNumber,
            item.duplicateStatus,
            item.duplicateTransactionId,
            item.duplicateAssessmentDigest,
            item.decision,
          ]);
      const uploaded = matches();
      expect(uploaded.filter(([, status]) => status === "possible_duplicate").length).toBeGreaterThan(20);
      expect(uploaded.some(([, , transactionId]) => transactionId === "posted")).toBe(true);
      expect(uploaded.some(([, status]) => status === "unique")).toBe(true);

      forgetFileMatches(file.batchId);
      expect(file.refused()).toBe("UNRESOLVED_DUPLICATES");
      expect(matches()).toEqual(uploaded);
    });
  });

  describe("a row close to both a posted transaction and another row", () => {
    it("shows the posted transaction and accepts one decision for both", async () => {
      postNearby("posted", "2026-07-16T01:06:00.000Z");
      const file = await stage([coffee("A", "00:00"), coffee("B", "02:00")]);
      expect(file.rows()[0]).toEqual(unique);
      expect(service.getReview(userId, file.batchId).items[1]).toMatchObject({
        duplicateStatus: "possible_duplicate",
        duplicateTransactionId: "posted",
        decision: "pending",
      });

      file.decide(1, "import_anyway");
      file.confirm();
      expect(postedPlatformIds()).toEqual(["A", "B"]);
    });

    it("keeps the decision when only the match in the file is left", async () => {
      postNearby("posted", "2026-07-16T01:06:00.000Z");
      const file = await stage([coffee("A", "00:00"), coffee("B", "02:00")]);
      file.decide(1, "import_anyway");
      database.db
        .update(transactions)
        .set({ voidedAt: "2026-07-17T00:00:00.000Z" })
        .where(eq(transactions.id, "posted"))
        .run();

      file.confirm();
      expect(postedPlatformIds()).toEqual(["A", "B"]);
    });
  });

  describe("decisions and edits during review", () => {
    it("clears a row whose only match is skipped and flags it again when the match returns", async () => {
      const file = await stage([coffee("A", "00:00"), coffee("B", "01:00")]);
      file.decide(0, "skip");
      expect(file.rows()).toEqual([["unique", "skip", null], unique]);
      expect(database.db.select().from(importBatches).get()).toMatchObject({ duplicateCount: 0 });

      file.decide(0, "import");
      expect(file.rows()).toEqual([unique, pending(0)]);
    });

    it("moves an undecided row to the next closest row", async () => {
      const file = await stage([coffee("A", "00:00"), coffee("B", "01:00"), coffee("C", "02:00")]);
      file.decide(1, "skip");
      expect(file.rows()[2]).toEqual(pending(0));
    });

    it.each([
      ["amount", { amount: "19.00" }],
      ["merchant", { merchantName: "Pine Diner" }],
      ["time", { transactionTime: "2026-07-16T02:00:00.000Z" }],
      ["type", { type: "income" }],
      ["currency", { currency: "USD" }],
    ] as const)("updates later rows when an edited %s removes and restores a match", async (_, change) => {
      const file = await stage([coffee("A", "00:00"), coffee("B", "01:00")]);
      const original = service.getReview(userId, file.batchId).items[0]!
        .normalizedData as NormalizedImportTransaction;

      file.edit(0, change);
      expect(file.rows()).toEqual([unique, unique]);
      file.edit(0, original);
      expect(file.rows()).toEqual([unique, pending(0)]);
    });

    it("flags the edited row when it moves next to an earlier row", async () => {
      const file = await stage([
        coffee("A", "00:00"),
        validRow("B", "2026-07-16 09:01:00", "Cedar Coffee", "20.00"),
      ]);
      expect(file.edit(1, { amount: "18.00" })).toMatchObject({
        duplicateStatus: "possible_duplicate",
        decision: "pending",
        warnings: [{ code: "DUPLICATE_MATCH", matchedRowNumber: 3 }],
      });
      expect(file.edit(1, { amount: "20.00" })).toMatchObject({
        duplicateStatus: "unique",
        decision: "import",
        warnings: [],
      });
    });

    it("keeps an explicit skip whatever happens to the match", async () => {
      const file = await stage([coffee("A", "00:00"), coffee("B", "01:00")]);
      file.decide(1, "skip");
      file.edit(0, { amount: "19.00" });
      expect(file.rows()[1]).toEqual(["unique", "skip", null]);
      file.edit(0, { amount: "18.00", transactionTime: "2026-07-16T01:01:00.000Z" });
      expect(file.rows()[1]![1]).toBe("skip");
      file.edit(0, { amount: "19.00" });
      expect(file.rows()[1]![1]).toBe("skip");

      file.confirm();
      expect(postedPlatformIds()).toEqual(["A"]);
    });

    it("keeps an explicit keep whatever happens to the match", async () => {
      const file = await stage([coffee("A", "00:00"), coffee("B", "01:00")]);
      file.decide(1, "import_anyway");
      file.edit(0, { amount: "19.00" });
      expect(file.rows()[1]).toEqual(["unique", "import_anyway", null]);
      file.edit(0, { amount: "18.00" });
      expect(file.rows()[1]).toEqual(kept(0));
      file.edit(0, { transactionTime: "2026-07-16T01:01:00.000Z" });
      expect(file.rows()[1]).toEqual(kept(0));

      file.confirm();
      expect(postedPlatformIds()).toEqual(["A", "B"]);
    });

    it("cannot post a kept row whose platform ID another row takes over", async () => {
      const file = await stage([coffee("A", "00:00"), coffee("B", "01:00")]);
      file.decide(1, "import_anyway");
      file.edit(0, { platformTransactionId: "B" });
      expect(file.rows()[1]).toEqual(["duplicate", "skip", 0]);

      file.confirm();
      expect(postedPlatformIds()).toEqual(["B"]);
    });

    it("keeps a decision when the kept row is saved without changing what identifies it", async () => {
      const file = await stage([coffee("A", "00:00"), coffee("B", "01:00")]);
      file.decide(1, "import_anyway");
      expect(file.edit(1, { description: "Second cup" }).decision).toBe("import_anyway");
      expect(file.edit(1, { transactionTime: "2026-07-16T01:02:00.000Z" }).decision).toBe("pending");
    });

    it("returns a kept row to review when an edit elsewhere uncovers a new posted match", async () => {
      const file = await stage([coffee("A", "00:00"), coffee("B", "01:00")]);
      file.decide(1, "import_anyway");
      postNearby("posted-later", "2026-07-16T01:05:30.000Z");
      file.edit(0, { amount: "19.00" });
      expect(service.getReview(userId, file.batchId).items[1]).toMatchObject({
        decision: "pending",
        duplicateTransactionId: "posted-later",
      });
    });

    it("keeps the copy of a skipped row out until the user asks for it", async () => {
      const file = await stage([
        coffee("A", "00:00"),
        coffee("A", "00:00"),
        coffee("B", "01:00"),
      ]);
      expect(file.rows()).toEqual([unique, ["duplicate", "skip", 0], pending(0)]);

      file.decide(0, "skip");
      expect(file.rows()).toEqual([skipped, skipped, unique]);

      file.decide(1, "import");
      expect(file.rows()).toEqual([skipped, unique, pending(1)]);
    });

    it("keeps the copy out when the first row is skipped from its edit form", async () => {
      const file = await stage([coffee("A", "00:00"), coffee("A", "00:00")]);
      file.edit(0, {}, "skip");
      expect(file.rows()).toEqual([skipped, skipped]);
    });

    it.each<[string, Partial<NormalizedImportTransaction>]>([
      ["renamed", { merchantName: "Cedar Coffee Downtown" }],
      ["corrected to another payment", { amount: "19.00", platformTransactionId: "B" }],
    ])("asks the user before it imports the copy of a row that is %s", async (_, change) => {
      const file = await stage([coffee("", "00:00"), coffee("", "00:00")]);
      expect(file.rows()).toEqual([unique, ["duplicate", "skip", 0]]);

      file.edit(0, change);
      const copy = service.getReview(userId, file.batchId).items[1]!;
      expect(copy).toMatchObject({ duplicateStatus: "unique", decision: "skip" });
      expect(copy.warnings.map((warning) => localizeServerMessage(warning.message, "zh"))).toEqual([
        "原与本批次第 3 行完全相同，已跳过。如果是另一笔付款，请改为导入",
      ]);

      file.decide(1, "import");
      expect(service.getReview(userId, file.batchId).items[1]).toMatchObject({
        decision: "import",
        warnings: [],
      });
    });

    it("keeps the copy out when an edit makes its original match a posted transaction", async () => {
      insertTransaction(database.db, userId, "posted", {
        source: "alipay",
        amountMinor: 1_800,
        merchantName: "Cedar Coffee",
        transactionTime: "2026-07-16T03:00:00.000Z",
      });
      const file = await stage([coffee("A", "00:00"), coffee("A", "00:00")]);
      expect(file.edit(0, { transactionTime: "2026-07-16T03:00:00.000Z" }).decision).toBe("skip");
      expect(file.rows()[1]).toEqual(skipped);
    });

    it("leaves the copy of a skipped row skipped when the user skipped it too", async () => {
      const file = await stage([coffee("A", "00:00"), coffee("A", "00:00")]);
      file.decide(1, "skip");
      file.decide(0, "skip");
      expect(file.rows()).toEqual([["unique", "skip", null], ["unique", "skip", null]]);
    });

    it("compares a skipped row with the file when the user brings it back", async () => {
      const file = await stage([
        coffee("A", "00:00"),
        "CLOSED,2026-07-16 09:01:00,Cedar Coffee,Item,18.00,Expense,Transaction closed,Alipay balance",
      ]);
      expect(file.rows()[1]).toEqual(["unique", "skip", null]);
      expect(file.decide(1, "import")).toBe("pending");
      expect(file.rows()[1]).toEqual(pending(0));
    });
  });
});
