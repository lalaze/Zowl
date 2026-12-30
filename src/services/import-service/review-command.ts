import { and, eq } from "drizzle-orm";

import type { Database } from "@/db/client";
import { categories, importItems } from "@/db/schema";
import { categoryKindSupportsTransaction } from "@/lib/category-kind";
import { decimalToMinor, minorToDecimal } from "@/lib/money";
import { normalizeTransactionTime } from "@/lib/transaction-time";
import { createCategorizationService } from "@/services/categorization-service";
import { createTransactionFingerprint } from "@/lib/fingerprint";
import {
  createAlipayBillEnrichmentMatcher,
  isTargetEnrichment,
} from "@/services/import-service/alipay-enrichment";
import type { ImportItemEditInput } from "@/services/import-service/cleaner";
import { ImportServiceError } from "@/services/import-service/error";
import {
  duplicateWarning,
  isEnrichedByAnotherRow,
  refreshFileDuplicates,
  type RowChoice,
} from "@/services/import-service/file-duplicates";
import { storedNormalizedSchema } from "@/services/import-service/schema";
import {
  assertBatchReviewing,
  ownedImportItem,
  refreshImportBatchCounts,
  requireImportBatch,
  requireImportItem,
} from "@/services/import-service/state";
import type { NormalizedImportTransaction } from "@/services/import-service/types";
import type {
  BillEnrichmentField,
  BillEnrichmentResolution,
} from "@/services/import-service/types";
import { withVoidedNotes } from "@/services/import-service/voided-payments";

function identity(data: NormalizedImportTransaction) {
  return data.type && data.amountMinor && data.transactionTime
    ? createTransactionFingerprint({
        ...data,
        type: data.type,
        amountMinor: data.amountMinor,
        transactionTime: data.transactionTime,
      })
    : null;
}

export function createImportReviewCommands(database: Database) {
  const categorization = createCategorizationService(database);
  const enrichmentMatcher = createAlipayBillEnrichmentMatcher(database);

  /** A missing batch reads as a missing item here, unlike in updateItem. */
  function requireEditableItem(userId: string, batchId: string, itemId: string) {
    const item = requireImportItem(database, userId, batchId, itemId);
    assertBatchReviewing(requireImportBatch(database, userId, batchId));
    return item;
  }

  function updateItem(
    userId: string,
    batchId: string,
    itemId: string,
    input: ImportItemEditInput,
  ) {
    assertBatchReviewing(requireImportBatch(database, userId, batchId));
    const item = requireImportItem(database, userId, batchId, itemId);

    const current = storedNormalizedSchema.safeParse(item.normalizedData);
    if (!current.success) {
      throw new ImportServiceError("INVALID_STAGED_DATA", "Staged data is corrupted", 409);
    }
    let amountMinor: number;
    try {
      amountMinor = decimalToMinor(input.amount, input.currency);
      if (amountMinor <= 0) throw new Error("zero");
    } catch {
      throw new ImportServiceError("INVALID_AMOUNT", "Invalid amount format", 422);
    }

    let categoryId = input.categoryId;
    let categoryName: string | null = null;
    if (categoryId) {
      const category = database
        .select({ id: categories.id, name: categories.name, kind: categories.kind })
        .from(categories)
        .where(and(eq(categories.id, categoryId), eq(categories.userId, userId)))
        .get();
      if (!category) {
        throw new ImportServiceError("CATEGORY_NOT_FOUND", "Selected category does not exist", 422);
      }
      if (!categoryKindSupportsTransaction(category.kind, input.type)) {
        throw new ImportServiceError(
          "CATEGORY_KIND_MISMATCH",
          "Selected category does not support this transaction type",
          422,
        );
      }
      categoryName = category.name;
    } else {
      const suggestion = categorization.suggest({
        userId,
        type: input.type,
        merchantName: input.merchantName,
        description: input.description,
      });
      categoryId = suggestion.categoryId;
      categoryName = suggestion.categoryName;
    }

    const transactionTime = normalizeTransactionTime(input.transactionTime);
    const data: NormalizedImportTransaction = {
      type: input.type,
      amount: minorToDecimal(amountMinor, input.currency),
      amountMinor,
      currency: input.currency,
      merchantName: input.merchantName,
      description: input.description,
      categoryId,
      categoryName,
      transactionTime,
      source: current.data.source,
      paymentMethod: input.paymentMethod,
      platformTransactionId: input.platformTransactionId,
      status: input.status,
    };
    const matched = enrichmentMatcher.match(userId, data);
    const enrichmentData =
      isTargetEnrichment(matched) &&
      input.decision !== "skip" &&
      isEnrichedByAnotherRow(database, userId, batchId, itemId, data)
        ? null
        : matched;
    const choice: RowChoice =
      input.decision === "skip"
        ? "skip"
        : input.decision === "import_anyway"
          ? "keep"
          : item.decision === "import_anyway" &&
              !enrichmentData &&
              identity(current.data) === identity(data)
            ? "kept"
            : "none";

    database.transaction((tx) => {
      tx.update(importItems)
        .set({
          normalizedData: data as unknown as Record<string, unknown>,
          enrichmentData,
          validationErrors: [],
          warnings: [],
          resultCode: null,
          resultTransactionId: null,
          updatedAt: new Date().toISOString(),
          ...(isTargetEnrichment(enrichmentData)
            ? {
                duplicateStatus: "unique" as const,
                duplicateTransactionId: null,
                duplicateAssessmentDigest: null,
                decision:
                  choice === "skip"
                    ? ("skip" as const)
                    : enrichmentData.status === "conflict"
                      ? ("pending" as const)
                      : ("import" as const),
              }
            : {}),
        })
        .where(ownedImportItem(userId, batchId, itemId))
        .run();
      refreshFileDuplicates(
        tx,
        userId,
        batchId,
        [current.data, data],
        isTargetEnrichment(enrichmentData) ? undefined : { itemId, choice },
      );
      refreshImportBatchCounts(tx, userId, batchId);
    });
    const updated = requireImportItem(database, userId, batchId, itemId);
    return withVoidedNotes(database, userId, batchId, [updated])[0]!;
  }

  /**
   * A skipped enriching row that comes back after another row took its platform
   * ID is a copy of that row.
   */
  function yieldRepeatedEnrichment(
    tx: Database,
    userId: string,
    batchId: string,
    item: ReturnType<typeof requireEditableItem>,
    decision: "skip" | "import" | "import_anyway",
  ) {
    const data = item.normalizedData as NormalizedImportTransaction;
    if (
      decision === "skip" ||
      item.decision !== "skip" ||
      !isTargetEnrichment(item.enrichmentData) ||
      !isEnrichedByAnotherRow(tx, userId, batchId, item.id, data)
    ) {
      return false;
    }
    tx.update(importItems)
      .set({ enrichmentData: null })
      .where(ownedImportItem(userId, batchId, item.id))
      .run();
    refreshFileDuplicates(tx, userId, batchId, [data], { itemId: item.id, choice: "none" });
    return true;
  }

  function setItemDecision(
    userId: string,
    batchId: string,
    itemId: string,
    decision: "skip" | "import" | "import_anyway",
  ) {
    const item = requireEditableItem(userId, batchId, itemId);
    if (
      item.enrichmentData?.status === "conflict" &&
      decision !== "skip"
    ) {
      throw new ImportServiceError(
        "UNRESOLVED_ENRICHMENT_CONFLICT",
        "Choose the current or statement value for each field first",
        409,
      );
    }
    if (item.validationErrors.length && decision !== "skip") {
      throw new ImportServiceError("ITEM_HAS_ERRORS", "Correct invalid fields first", 422);
    }
    const data = item.normalizedData as NormalizedImportTransaction;
    const comesBack =
      item.decision === "skip" && decision !== "skip" && !isTargetEnrichment(item.enrichmentData);
    const resolvedDecision =
      item.duplicateStatus === "duplicate"
        ? "skip"
        : item.duplicateStatus === "possible_duplicate" && decision === "import"
          ? "pending"
          : decision === "import_anyway" && item.duplicateStatus === "unique"
            ? "import"
            : decision;
    return database.transaction((tx) => {
      if (yieldRepeatedEnrichment(tx, userId, batchId, item, decision)) {
        refreshImportBatchCounts(tx, userId, batchId);
        return requireImportItem(tx, userId, batchId, itemId).decision;
      }
      if (comesBack) {
        const kept =
          decision === "import_anyway" && item.duplicateStatus === "possible_duplicate";
        refreshFileDuplicates(tx, userId, batchId, [data], {
          itemId,
          choice: kept ? "kept" : "none",
        });
      } else {
        tx.update(importItems)
          .set({
            decision: resolvedDecision,
            warnings:
              decision === "skip" && duplicateWarning(item.warnings)?.autoSkipped
                ? item.warnings.map((warning) => ({ ...warning, autoSkipped: undefined }))
                : item.warnings,
            updatedAt: new Date().toISOString(),
          })
          .where(ownedImportItem(userId, batchId, itemId))
          .run();
        if ((decision === "skip") !== (item.decision === "skip")) {
          refreshFileDuplicates(tx, userId, batchId, [data]);
        }
      }
      refreshImportBatchCounts(tx, userId, batchId);
      return requireImportItem(tx, userId, batchId, itemId).decision;
    });
  }

  function setEnrichmentResolution(
    userId: string,
    batchId: string,
    itemId: string,
    resolutions: Partial<
      Record<BillEnrichmentField, BillEnrichmentResolution>
    >,
  ) {
    const item = requireEditableItem(userId, batchId, itemId);
    const enrichment = item.enrichmentData;
    if (!enrichment?.targetKind) {
      throw new ImportServiceError(
        "ITEM_NOT_ENRICHMENT_CONFLICT",
        "This record has no actionable enrichment conflict",
        409,
      );
    }
    const merged = { ...enrichment.resolutions, ...resolutions };
    const resolved = enrichment.conflicts.every((field) => Boolean(merged[field]));
    const updated = {
      ...enrichment,
      status: resolved ? ("ready" as const) : ("conflict" as const),
      resolutions: merged,
    };
    database.transaction((tx) => {
      if (!yieldRepeatedEnrichment(tx, userId, batchId, item, "import")) {
        tx.update(importItems)
          .set({
            enrichmentData: updated,
            decision: resolved ? "import" : "pending",
            updatedAt: new Date().toISOString(),
          })
          .where(ownedImportItem(userId, batchId, itemId))
          .run();
        if (item.decision === "skip") {
          refreshFileDuplicates(tx, userId, batchId, [
            item.normalizedData as NormalizedImportTransaction,
          ]);
        }
      }
      refreshImportBatchCounts(tx, userId, batchId);
    });
    return requireImportItem(database, userId, batchId, itemId);
  }

  return { updateItem, setItemDecision, setEnrichmentResolution };
}
