import type { Database } from "@/db/client";
import { recognitionItems } from "@/db/schema";
import { categoryKindSupportsTransaction } from "@/lib/category-kind";
import type { AiCategorizationRuntimeResolver } from "@/services/ai-categorization-service";
import { createStagedItemCategorization } from "@/services/ai-categorization-service/staged-item-categorization";
import { findSuggestedCategory } from "@/services/screenshot-recognition-service/data";
import { ScreenshotRecognitionServiceError } from "@/services/screenshot-recognition-service/error";
import { stagedReceiptDataSchema } from "@/services/screenshot-recognition-service/schema";
import {
  getRecognitionJobRow,
  listRecognitionItems,
  notEditableError,
  ownedRecognitionItem,
  requireRecognitionItem,
  requireRecognitionJob,
} from "@/services/screenshot-recognition-service/state";

export function createScreenshotAiCategorizationWorkflow(
  database: Database,
  runtimeFor: AiCategorizationRuntimeResolver,
) {
  return createStagedItemCategorization(database, runtimeFor, {
    ServiceError: ScreenshotRecognitionServiceError,
    schema: stagedReceiptDataSchema,
    assertReviewing: (userId, jobId) => {
      const job = requireRecognitionJob(database, userId, jobId);
      if (job.status !== "reviewing") throw notEditableError();
    },
    isReviewing: (userId, jobId) =>
      getRecognitionJobRow(database, userId, jobId)?.status === "reviewing",
    listItems: (userId, jobId) => listRecognitionItems(database, userId, jobId),
    requireItem: (userId, jobId, itemId) =>
      requireRecognitionItem(database, userId, jobId, itemId),
    saveData: (userId, jobId, itemId, normalizedData) => {
      database
        .update(recognitionItems)
        .set({ normalizedData, updatedAt: new Date().toISOString() })
        .where(ownedRecognitionItem(userId, jobId, itemId))
        .run();
    },
    isClassifiable: (item) => item.status === "recognized",
    // The recognition provider named a usable category, so "Other" was its answer.
    isResolved: (userId, data) => {
      const suggested = findSuggestedCategory(
        database,
        userId,
        data.suggestedCategory,
      );
      return Boolean(
        suggested &&
          data.type &&
          categoryKindSupportsTransaction(suggested.kind, data.type) &&
          suggested.id === data.categoryId,
      );
    },
    withCategory: (data, category) => ({ ...data, categoryId: category.id }),
  });
}
