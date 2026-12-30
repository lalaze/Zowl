import type { Database } from "@/db/client";
import { importItems } from "@/db/schema";
import type { AiCategorizationRuntimeResolver } from "@/services/ai-categorization-service";
import { createStagedItemCategorization } from "@/services/ai-categorization-service/staged-item-categorization";
import { ImportServiceError } from "@/services/import-service/error";
import { storedNormalizedSchema } from "@/services/import-service/schema";
import {
  assertBatchReviewing,
  getImportBatchRow,
  listImportItems,
  ownedImportItem,
  requireImportBatch,
  requireImportItem,
} from "@/services/import-service/state";

export function createImportAiCategorizationWorkflow(
  database: Database,
  runtimeFor: AiCategorizationRuntimeResolver,
) {
  return createStagedItemCategorization(database, runtimeFor, {
    ServiceError: ImportServiceError,
    schema: storedNormalizedSchema,
    assertReviewing: (userId, batchId) => {
      assertBatchReviewing(requireImportBatch(database, userId, batchId));
    },
    isReviewing: (userId, batchId) =>
      getImportBatchRow(database, userId, batchId)?.status === "reviewing",
    listItems: (userId, batchId) => listImportItems(database, userId, batchId),
    requireItem: (userId, batchId, itemId) =>
      requireImportItem(database, userId, batchId, itemId),
    saveData: (userId, batchId, itemId, normalizedData) => {
      database
        .update(importItems)
        .set({ normalizedData, updatedAt: new Date().toISOString() })
        .where(ownedImportItem(userId, batchId, itemId))
        .run();
    },
    isClassifiable: (item) => !item.validationErrors.length,
    withCategory: (data, category) => ({
      ...data,
      categoryId: category.id,
      categoryName: category.name,
    }),
  });
}
