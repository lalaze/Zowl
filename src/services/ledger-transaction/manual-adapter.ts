import { z } from "zod";

import { db, type Database } from "@/db/client";
import {
  createLedgerTransactionService,
  LedgerTransactionError,
} from "@/services/ledger-transaction";
import { possibleDuplicateOverrideSchema } from "@/services/ledger-transaction/schema";
import { transactionInputFacts } from "@/services/ledger-transaction/validation";
import { createTransactionService } from "@/services/transaction-service";
import { transactionInputSchema } from "@/services/transaction-service/schema";

export const manualPostingInputSchema = transactionInputSchema.extend({
  confirmation: z.object({
    id: z.string().trim().min(1).max(160),
    version: z.number().int().positive(),
  }),
  duplicateOverride: possibleDuplicateOverrideSchema.optional(),
});

export type ManualPostingInput = z.infer<typeof manualPostingInputSchema>;

export function createManualPostingAdapter(database: Database = db) {
  const ledger = createLedgerTransactionService(database);
  const transactionReader = createTransactionService(database);

  function confirm(userId: string, input: ManualPostingInput) {
    const parsed = manualPostingInputSchema.parse(input);
    const result = ledger.confirmPosting(userId, {
      identity: parsed.confirmation,
      items: [
        {
          sourceItemRef: `manual:${parsed.confirmation.id}`,
          decision: "post",
          candidate: {
            facts: transactionInputFacts(parsed),
            provenance: { kind: "manual" },
          },
          duplicateOverride: parsed.duplicateOverride,
        },
      ],
    });

    if (result.status === "needs_review") return result;

    const outcome = result.items[0]!;
    const transaction = transactionReader.get(userId, outcome.transactionId!);
    if (!transaction) {
      throw new LedgerTransactionError(
        "CONFIRMATION_RESULT_MISSING",
        "Confirmation completed, but the transaction was not found",
        500,
      );
    }

    return {
      status: "completed" as const,
      confirmationId: result.confirmationId,
      outcome,
      transaction,
    };
  }

  return { confirm };
}

export const manualPostingAdapter = createManualPostingAdapter();
