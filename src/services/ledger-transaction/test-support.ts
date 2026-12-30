import { eq } from "drizzle-orm";

import type { Database } from "@/db/client";
import { transactionRevisions, transactions } from "@/db/schema";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import {
  LedgerTransactionError,
  type createLedgerTransactionService,
  type LedgerFacts,
} from "@/services/ledger-transaction";

export const latte: LedgerFacts = {
  type: "expense",
  amountMinor: 3580,
  currency: "CNY",
  merchantName: "Mountain Cafe",
  description: "Latte",
  categoryId: "food-a",
  transactionTime: "2026-07-16T04:30:00.000Z",
  paymentMethod: "Alipay balance",
};

export const books: LedgerFacts = {
  ...latte,
  amountMinor: 7200,
  merchantName: "Hill Bookshop",
  description: "Paperback",
  transactionTime: "2026-07-16T06:00:00.000Z",
};

/** Posts one manual candidate; `sequence` keeps its confirmation id apart from earlier ones. */
export function postManual(
  ledger: ReturnType<typeof createLedgerTransactionService>,
  sequence: number,
  facts: LedgerFacts,
  userId: string,
) {
  const result = ledger.confirmPosting(userId, {
    identity: { id: `confirmation-${sequence}`, version: 1 },
    items: [
      {
        sourceItemRef: `item-${sequence}`,
        decision: "post",
        candidate: { facts, provenance: { kind: "manual" } },
      },
    ],
  });
  const outcome = result.status === "completed" ? result.items[0] : null;
  if (outcome?.outcome !== "posted") throw new Error("expected a posted candidate");
  return { transactionId: outcome.transactionId!, revisionId: outcome.revisionId! };
}

/** The ledger error `run` throws, with its message as a Chinese user reads it. */
export function ledgerRejection(run: () => unknown) {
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
  throw new Error("expected the ledger to reject this");
}

export function transactionRow(db: Database, id: string) {
  return db.select().from(transactions).where(eq(transactions.id, id)).get();
}

export function revisionsOf(db: Database, transactionId: string) {
  return db
    .select()
    .from(transactionRevisions)
    .where(eq(transactionRevisions.transactionId, transactionId))
    .orderBy(transactionRevisions.revisionNumber)
    .all();
}
