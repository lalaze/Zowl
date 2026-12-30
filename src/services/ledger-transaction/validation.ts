import { and, eq } from "drizzle-orm";

import type { Database } from "@/db/client";
import { categories } from "@/db/schema";
import { categoryKindSupportsTransaction } from "@/lib/category-kind";
import { decimalToMinor } from "@/lib/money";
import { LedgerTransactionError } from "@/services/ledger-transaction/error";
import type {
  LedgerFacts,
  SourceProvenance,
} from "@/services/ledger-transaction/schema";
import { stagedCandidateFacts } from "@/services/ledger-transaction/staged-outcome";
import type { TransactionInput } from "@/services/transaction-service/schema";

type TransactionType = "expense" | "income" | "transfer" | "refund";

export function ledgerCategoryIssue(
  database: Database,
  userId: string,
  categoryId: string | null,
  type: TransactionType,
) {
  if (!categoryId) return null;
  const category = database
    .select({ kind: categories.kind })
    .from(categories)
    .where(and(eq(categories.id, categoryId), eq(categories.userId, userId)))
    .get();
  return category && categoryKindSupportsTransaction(category.kind, type)
    ? null
    : {
        code: "invalid_category" as const,
        message:
          "Selected category is missing or incompatible with this transaction type",
      };
}

export function assertLedgerCategory(
  database: Database,
  userId: string,
  categoryId: string | null,
  type: TransactionType,
) {
  const issue = ledgerCategoryIssue(database, userId, categoryId, type);
  if (issue) {
    throw new LedgerTransactionError("INVALID_CATEGORY", issue.message, 422);
  }
}

/** The ledger facts of a transaction form, whose amount is still decimal text. */
export function transactionInputFacts(input: TransactionInput): LedgerFacts {
  let amountMinor: number;
  try {
    amountMinor = decimalToMinor(input.amount, input.currency);
  } catch (error) {
    throw new LedgerTransactionError(
      "INVALID_AMOUNT",
      error instanceof Error ? error.message : "Invalid amount format",
      422,
    );
  }
  return stagedCandidateFacts({ ...input, amountMinor });
}

export function transactionSource(provenance: SourceProvenance) {
  return provenance.kind === "file_import"
    ? provenance.platform
    : provenance.kind === "screenshot_recognition"
      ? ("screenshot" as const)
      : (provenance.kind === "notification_capture" || provenance.kind === "payment_page_capture")
        ? provenance.platform
      : ("manual" as const);
}

export function platformTransactionId(provenance: SourceProvenance) {
  return provenance.kind === "manual" || provenance.kind === "recurring_expense"
    ? null
    : provenance.platformTransactionId;
}
