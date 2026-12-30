import { and, eq } from "drizzle-orm";

import type { Database } from "@/db/client";
import { recognitionItems, recognitionJobs } from "@/db/schema";
import { cohortCandidate, createDeduplicationService } from "@/services/deduplication-service";
import { createCandidateCohort } from "@/services/deduplication-service/cohort";
import {
  duplicateAssessmentDigest,
  toDuplicateAssessment,
} from "@/services/ledger-transaction/review-decision";
import {
  assertOwnedCategory,
  compareStagedTransactions,
  deduplicationInput,
  resolveSuggestedCategory,
  safeStoredData,
  withoutCategorySuggestion,
} from "@/services/screenshot-recognition-service/data";
import { ScreenshotRecognitionServiceError } from "@/services/screenshot-recognition-service/error";
import type { createScreenshotReviewQueries } from "@/services/screenshot-recognition-service/review-query";
import {
  confirmableReceiptDataSchema,
  receiptDecisionSchema,
  receiptItemEditSchema,
  type ConfirmableReceiptData,
  type ReceiptDecision,
  type ReceiptItemEdit,
} from "@/services/screenshot-recognition-service/schema";
import {
  listRecognitionItems,
  notEditableError,
  ownedRecognitionItem,
  ownedRecognitionJob,
  requireRecognitionItem,
  requireRecognitionJob,
} from "@/services/screenshot-recognition-service/state";

type RecognitionItem = typeof recognitionItems.$inferSelect;
type GetItem = ReturnType<typeof createScreenshotReviewQueries>["getItem"];

export function createScreenshotReviewCommands(
  database: Database,
  getItem: GetItem,
) {
  function findBatchDuplicate(
    tx: Database,
    item: RecognitionItem,
    data: ConfirmableReceiptData,
  ) {
    let possibleDuplicate = false;
    for (const other of listRecognitionItems(tx, item.userId, item.jobId)) {
      if (other.id === item.id || other.decision === "skip") continue;
      const parsed = confirmableReceiptDataSchema.safeParse(other.normalizedData);
      if (!parsed.success) continue;
      const status = compareStagedTransactions(data, parsed.data);
      if (status === "duplicate") return status;
      if (status === "possible_duplicate") possibleDuplicate = true;
    }
    return possibleDuplicate ? ("possible_duplicate" as const) : null;
  }

  /** The items the final review compares this one with: those posted before it. */
  function earlierItems(tx: Database, item: RecognitionItem) {
    const cohort = createCandidateCohort();
    for (const other of listRecognitionItems(tx, item.userId, item.jobId)) {
      if (other.position >= item.position || other.decision === "skip") continue;
      const parsed = confirmableReceiptDataSchema.safeParse(other.normalizedData);
      if (parsed.success) cohort.add(cohortCandidate(other.id, deduplicationInput(parsed.data)));
    }
    return cohort;
  }

  /**
   * Assesses an item as the final review will, so that a decision to post it
   * anyway still holds there. A unique item is also compared with later ones.
   */
  function assessDuplicates(
    tx: Database,
    item: RecognitionItem,
    data: ConfirmableReceiptData,
  ) {
    const ledgerMatch = createDeduplicationService(tx).check(
      item.userId,
      deduplicationInput(data),
      { cohort: earlierItems(tx, item) },
    );
    const assessment = toDuplicateAssessment(ledgerMatch);
    const batchMatch =
      ledgerMatch.status === "unique"
        ? findBatchDuplicate(tx, item, data)
        : assessment.matchedCandidateRef
          ? ledgerMatch.status
          : null;
    const message = batchMatch
      ? batchMatch === "duplicate"
        ? "Identical transaction to another screenshot in this batch"
        : "Similar amount, merchant, and time to another screenshot in this batch"
      : ledgerMatch.reason;
    const warnings = item.warnings.filter(
      (warning) => !/duplicate|identical|重复|完全相同/iu.test(warning),
    );
    if (message) warnings.push(message);
    return {
      duplicateStatus: batchMatch ?? ledgerMatch.status,
      duplicateTransactionId: ledgerMatch.transactionId,
      duplicateAssessmentDigest:
        ledgerMatch.status === "possible_duplicate"
          ? duplicateAssessmentDigest(assessment)
          : null,
      warnings,
    };
  }

  /** Runs one review change in a transaction that holds the still-editable job. */
  function changeItem(
    userId: string,
    jobId: string,
    itemId: string,
    change: (
      tx: Database,
      item: RecognitionItem,
    ) => Partial<typeof recognitionItems.$inferInsert>,
  ) {
    requireRecognitionJob(database, userId, jobId);
    database.transaction((tx) => {
      const acquired = tx
        .update(recognitionJobs)
        .set({ updatedAt: new Date().toISOString() })
        .where(
          and(
            ownedRecognitionJob(userId, jobId),
            eq(recognitionJobs.status, "reviewing"),
          ),
        )
        .returning({ id: recognitionJobs.id })
        .all();
      if (!acquired.length) throw notEditableError();
      const item = requireRecognitionItem(tx, userId, jobId, itemId);
      tx.update(recognitionItems)
        .set({
          ...change(tx, item),
          resultCode: null,
          updatedAt: new Date().toISOString(),
        })
        .where(ownedRecognitionItem(userId, jobId, itemId))
        .run();
    });
    return getItem(userId, jobId, itemId);
  }

  function updateItem(
    userId: string,
    jobId: string,
    itemId: string,
    rawInput: ReceiptItemEdit,
  ) {
    const input = receiptItemEditSchema.parse(rawInput);
    return changeItem(userId, jobId, itemId, (tx, item) => {
      assertOwnedCategory(tx, userId, input.categoryId, input.type);
      const data = confirmableReceiptDataSchema.parse({
        ...withoutCategorySuggestion(safeStoredData(item.normalizedData)),
        ...input,
        source: "screenshot",
      });
      data.categoryId =
        input.categoryId ?? resolveSuggestedCategory(tx, userId, data);
      const duplicates = assessDuplicates(tx, item, data);
      const decision =
        duplicates.duplicateStatus === "duplicate"
          ? "skip"
          : duplicates.duplicateStatus === "possible_duplicate"
            ? item.decision === "skip" || item.decision === "import_anyway"
              ? item.decision
              : "pending"
            : item.decision === "skip"
              ? "skip"
              : "import";
      return {
        ...duplicates,
        status: "recognized",
        normalizedData: data,
        validationErrors: [],
        decision,
      };
    });
  }

  function setDecision(
    userId: string,
    jobId: string,
    itemId: string,
    rawDecision: ReceiptDecision,
  ) {
    const decision = receiptDecisionSchema.parse(rawDecision);
    return changeItem(userId, jobId, itemId, (tx, item) => {
      if (decision === "skip") return { decision };
      const complete = confirmableReceiptDataSchema.safeParse(item.normalizedData);
      if (!complete.success || item.validationErrors.length) {
        throw new ScreenshotRecognitionServiceError(
          "RECOGNITION_ITEM_INVALID",
          "Complete and save required fields first",
          422,
        );
      }
      const duplicates = assessDuplicates(tx, item, complete.data);
      if (duplicates.duplicateStatus === "duplicate") {
        return { ...duplicates, decision: "skip" };
      }
      if (duplicates.duplicateStatus === "possible_duplicate") {
        return {
          ...duplicates,
          decision: decision === "import" ? "pending" : decision,
        };
      }
      // The match can be gone since the user was asked, and then nothing is left to override.
      if (decision === "import_anyway" && item.duplicateStatus === "possible_duplicate") {
        return { ...duplicates, decision: "import" };
      }
      if (decision === "import_anyway") {
        throw new ScreenshotRecognitionServiceError(
          "DUPLICATE_OVERRIDE_INVALID",
          "Only possible duplicates can be marked to import anyway",
          422,
        );
      }
      return { ...duplicates, decision };
    });
  }

  return { updateItem, setDecision };
}
