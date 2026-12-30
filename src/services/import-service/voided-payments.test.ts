import { and, eq, isNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { transactions } from "@/db/schema";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import { createLocalFileStorage } from "@/services/file-storage-service";
import { createImportService } from "@/services/import-service";
import { insertTransaction, stageRows, useTemporaryStorage, validRow } from "@/services/import-service/test-support";
import { createLedgerTransactionService } from "@/services/ledger-transaction";
import { stagedCandidateFacts } from "@/services/ledger-transaction/staged-outcome";
import { createTestDatabase, insertCategory, insertUser, type TestDatabase } from "@/test/database";

const userId = "voided-user";
const note = "这笔交易之前记过账，后来作废了。导入会重新记账";

describe("the note on a payment that was voided before", () => {
  let database: TestDatabase;
  let removeStorage: () => Promise<void>;
  let service: ReturnType<typeof createImportService>;

  beforeEach(async () => {
    database = createTestDatabase();
    insertUser(database.db, { id: userId });
    insertCategory(database.db, { id: "food", userId, name: "Food", kind: "expense", isSystem: true });
    insertCategory(database.db, { id: "other", userId, name: "Other", kind: "both", isSystem: true });
    removeStorage = await useTemporaryStorage();
    service = createImportService(database.db, createLocalFileStorage(database.db));
  });

  afterEach(async () => {
    database.sqlite.close();
    await removeStorage();
  });

  const paidRow = validRow("ALI-1", "2026-07-16 09:00:00", "Cedar Coffee", "18.00");
  const stage = (...rows: string[]) => stageRows(service, userId, rows);

  async function stageGeneric(...rows: string[]) {
    const text = ["id,date,merchant,amount,type", ...rows].join("\n");
    const { batchId } = await service.upload(userId, new File([text], "ledger.csv", { type: "text/csv" }));
    return { batchId, items: service.getReview(userId, batchId).items };
  }

  function active(platformTransactionId: string) {
    return database.db.select().from(transactions)
      .where(and(eq(transactions.platformTransactionId, platformTransactionId), isNull(transactions.voidedAt))).get()!;
  }

  function voidPayment(platformTransactionId: string) {
    const current = active(platformTransactionId);
    createLedgerTransactionService(database.db).voidTransaction(userId, {
      operationId: `void-${current.id}`,
      targets: [{ transactionId: current.id, expectedRevisionId: current.currentRevisionId! }],
    });
  }

  type Item = Pick<ReturnType<typeof service.getReview>["items"][number], "warnings">;
  const notes = (item: Item | null | undefined) =>
    item!.warnings.map((warning) => localizeServerMessage(warning.message, "zh")).filter((text) => text === note);

  function edit(batchId: string, item: ReturnType<typeof service.getReview>["items"][number], change: object) {
    const data = item.normalizedData!;
    return service.updateItem(userId, batchId, item.id, {
      type: data.type!, amount: data.amount, currency: data.currency, merchantName: data.merchantName,
      description: data.description, categoryId: data.categoryId, transactionTime: data.transactionTime!,
      paymentMethod: data.paymentMethod, platformTransactionId: data.platformTransactionId, status: data.status,
      decision: "import", ...change,
    });
  }

  it("stays when the row is edited, also on the row the edit returns", async () => {
    service.confirm(userId, (await stage(paidRow)).batchId);
    voidPayment("ALI-1");
    const { batchId, items } = await stage(paidRow);

    expect(notes(edit(batchId, items[0]!, { merchantName: "Cedar Cafe" }))).toEqual([note]);
    expect(notes(service.getReview(userId, batchId).items[0])).toEqual([note]);
  });

  it("appears when the payment is voided after the upload, and not on the finished batch", async () => {
    const first = await stage(paidRow);
    const second = await stage(paidRow);
    expect(notes(first.items[0])).toEqual([]);
    service.confirm(userId, first.batchId);
    voidPayment("ALI-1");

    expect(notes(service.getReview(userId, second.batchId).items[0])).toEqual([note]);
    expect(notes(service.getReview(userId, first.batchId).items[0])).toEqual([]);
  });

  it("is on the rows of both review dialogs", async () => {
    service.confirm(userId, (await stage(paidRow, validRow("ALI-2", "2026-07-17 09:00:00", "Maple Books", "20.00"))).batchId);
    voidPayment("ALI-1");
    voidPayment("ALI-2");
    insertTransaction(database.db, userId, "manual", {
      source: "manual", amountMinor: 1_800, merchantName: "Cedar Coffee", transactionTime: "2026-07-16T01:01:00.000Z",
    });
    const { batchId } = await stage(paidRow, validRow("ALI-2", "2026-07-17 09:00:00", "Maple Books", "unknown"));

    expect(notes(service.getNextUnresolvedDuplicate(userId, batchId)?.item)).toEqual([note]);
    expect(notes(service.getNextUnresolvedError(userId, batchId))).toEqual([note]);
  });

  it("reads the ledger once for all rows", async () => {
    const rows = Array.from({ length: 30 }, (_, index) =>
      validRow(`ALI-${index}`, "2026-07-16 09:00:00", "Cedar Coffee", `${index + 1}.00`));
    const small = (await stage(rows[0]!)).batchId;
    const large = (await stage(...rows)).batchId;
    const prepare = vi.spyOn(database.sqlite, "prepare");
    const statements = (batchId: string) => {
      prepare.mockClear();
      service.getReview(userId, batchId);
      return prepare.mock.calls.length;
    };
    expect(statements(large)).toBe(statements(small));
  });

  describe("with IDs of a generic statement, which can start again", () => {
    const coffee = "1,2026-07-01 09:00:00,Cedar Coffee,18.00,expense";

    it("is only on a row whose amount and time are equal too", async () => {
      service.confirm(userId, (await stageGeneric(coffee)).batchId);
      voidPayment("1");

      expect(notes((await stageGeneric(coffee)).items[0])).toEqual([note]);
      for (const other of [
        "1,2026-08-01 12:00:00,Harbor Bakery,30.00,expense",
        "1,2026-08-01 12:00:00,Harbor Bakery,18.00,expense",
        "1,2026-07-01 09:00:00,Harbor Bakery,30.00,expense",
      ]) {
        expect(notes((await stageGeneric(other)).items[0])).toEqual([]);
      }
    });

    it("knows the payment by what its statement said, whatever was changed since", async () => {
      const first = await stageGeneric(coffee);
      edit(first.batchId, first.items[0]!, { amount: "20.00", transactionTime: "2026-07-02T01:00:00.000Z" });
      service.confirm(userId, first.batchId);
      const posted = active("1");
      createLedgerTransactionService(database.db).amendTransaction(userId, {
        transactionId: posted.id, expectedRevisionId: posted.currentRevisionId!, operationId: "amend",
        facts: { ...stagedCandidateFacts(posted), amountMinor: 2_100, transactionTime: "2026-07-03T01:00:00.000Z" },
        learnCategoryRule: false,
      });
      voidPayment("1");

      const { batchId, items } = await stageGeneric(coffee);
      expect(notes(items[0])).toEqual([note]);
      expect(notes(edit(batchId, items[0]!, { amount: "19.00" }))).toEqual([note]);
      expect(notes((await stageGeneric("1,2026-07-02 09:00:00,Cedar Coffee,20.00,expense")).items[0])).toEqual([note]);
    });
  });
});
