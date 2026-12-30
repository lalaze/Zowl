import { db, type Database } from "@/db/client";
import {
  createLedgerTransactionService,
  LedgerTransactionError,
} from "@/services/ledger-transaction";
import { transactionInputFacts } from "@/services/ledger-transaction/validation";
import { createTransactionService } from "@/services/transaction-service";
import {
  transactionAmendmentInputSchema,
  type TransactionAmendmentInput,
} from "@/services/transaction-service/schema";

export function createTransactionAmendmentAdapter(database: Database = db) {
  const ledger = createLedgerTransactionService(database);
  const transactionReader = createTransactionService(database);

  function amend(
    userId: string,
    transactionId: string,
    input: TransactionAmendmentInput,
  ) {
    const parsed = transactionAmendmentInputSchema.parse(input);
    const outcome = ledger.amendTransaction(userId, {
      transactionId,
      expectedRevisionId: parsed.expectedRevisionId,
      operationId: parsed.operationId,
      facts: transactionInputFacts(parsed),
      duplicateOverride: parsed.duplicateOverride,
      learnCategoryRule: parsed.learnCategoryRule,
    });
    if (outcome.status !== "completed") return outcome;

    const transaction = transactionReader.get(userId, transactionId);
    if (!transaction) {
      throw new LedgerTransactionError(
        "TRANSACTION_NOT_FOUND",
        "Transaction not found",
        404,
      );
    }
    return { ...outcome, transaction };
  }

  return { amend };
}

export const transactionAmendmentAdapter =
  createTransactionAmendmentAdapter();
