import { randomUUID } from "node:crypto";

import { and, eq, isNotNull } from "drizzle-orm";

import type { Database } from "@/db/client";
import {
  importBatches,
  importItems,
  transactions,
  transactionSupplementalEvidence,
} from "@/db/schema";
import { createCategorizationService } from "@/services/categorization-service";
import {
  ambiguousEnrichment,
  createAlipayBillEnrichmentMatcher,
  isTargetEnrichment,
} from "@/services/import-service/alipay-enrichment";
import type { FileStorage } from "@/services/file-storage-service";
import { cleanParsedTransaction } from "@/services/import-service/cleaner";
import { ImportServiceError } from "@/services/import-service/error";
import { createFileDuplicateReview } from "@/services/import-service/file-duplicates";
import { GenericCsvBillParser } from "@/services/import-service/parsers/generic-csv-bill-parser";
import { resolveBillParser } from "@/services/import-service/parsers";
import {
  ownedImportBatch,
  ownedImportItems,
  refreshImportBatchCounts,
  requireImportBatch,
} from "@/services/import-service/state";
import {
  parseTabularFile,
  TabularFileError,
} from "@/services/import-service/tabular-file";
import type {
  FieldMapping,
  BillEnrichmentData,
  ImportDecision,
  ImportSource,
  ParsedTransaction,
} from "@/services/import-service/types";

function chunks<T>(items: T[], size: number) {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

/** The IDs of this source whose transaction, posted or enriched from a statement, was voided. */
function voidedPlatformIds(database: Database, userId: string, source: ImportSource) {
  const voided = and(eq(transactions.userId, userId), isNotNull(transactions.voidedAt));
  const posted = database
    .select({ id: transactions.platformTransactionId })
    .from(transactions)
    .where(and(voided, eq(transactions.source, source), isNotNull(transactions.platformTransactionId)))
    .all();
  const enriched = database
    .select({ id: transactionSupplementalEvidence.platformTransactionId })
    .from(transactionSupplementalEvidence)
    .innerJoin(transactions, eq(transactions.id, transactionSupplementalEvidence.transactionId))
    .where(and(voided, eq(transactionSupplementalEvidence.source, source)))
    .all();
  return new Set([...posted, ...enriched].map(({ id }) => id));
}

export function createImportStagingWorkflow(
  database: Database,
  storage: FileStorage,
) {
  const categorization = createCategorizationService(database);
  const enrichmentMatcher = createAlipayBillEnrichmentMatcher(database);

  function stageItems(
    source: Database,
    userId: string,
    batchId: string,
    platform: ImportSource,
    parsedItems: ParsedTransaction[],
  ) {
    const now = new Date().toISOString();
    const voidedIds = voidedPlatformIds(source, userId, platform);
    const duplicates = createFileDuplicateReview(source, userId);

    const rows = parsedItems.map((parsed) => {
      const cleaned = cleanParsedTransaction(parsed);
      const data = cleaned.data;
      const requiredFacts =
        cleaned.errors.length === 0 &&
        data.type &&
        data.amountMinor &&
        data.transactionTime
          ? {
              type: data.type,
              amountMinor: data.amountMinor,
              transactionTime: data.transactionTime,
            }
          : null;
      let enrichmentData: BillEnrichmentData | null = null;
      if (requiredFacts) {
        const suggestion = categorization.suggest({
          userId,
          type: requiredFacts.type,
          merchantName: data.merchantName,
          description: data.description,
        });
        data.categoryId = suggestion.categoryId;
        data.categoryName = suggestion.categoryName;
        enrichmentData = cleaned.shouldSkip
          ? null
          : enrichmentMatcher.match(userId, data);
      }
      return { parsed, cleaned, data, requiredFacts, enrichmentData };
    });

    const enrichmentClaims = new Map<string, typeof rows>();
    for (const row of rows) {
      if (isTargetEnrichment(row.enrichmentData)) {
        const targetId = row.enrichmentData.targetId;
        const claimed = enrichmentClaims.get(targetId) ?? [];
        claimed.push(row);
        enrichmentClaims.set(targetId, claimed);
      }
    }
    for (const [targetId, claimed] of enrichmentClaims) {
      if (claimed.length < 2) continue;
      for (const row of claimed) {
        row.enrichmentData = ambiguousEnrichment(row.enrichmentData!.proposed, [
          targetId,
        ]);
      }
    }

    const values = rows.map(({ parsed, cleaned, data, requiredFacts, enrichmentData }) => {
      const row = {
        id: randomUUID(),
        rowNumber: parsed.rowNumber,
        enrichmentData,
        warnings: cleaned.warnings,
        duplicateAssessmentDigest: null,
      };
      const facts =
        requiredFacts && !isTargetEnrichment(enrichmentData)
          ? { ...row, data: { ...data, ...requiredFacts } }
          : null;
      const unassessedDecision: ImportDecision =
        cleaned.errors.length || enrichmentData?.status === "conflict" ? "pending" : "import";
      const review = facts
        ? duplicates.assess(facts, cleaned.shouldSkip ? "skip" : "none", !cleaned.shouldSkip)
        : {
            duplicateStatus: "unique" as const,
            duplicateTransactionId: null,
            warnings: cleaned.warnings,
            decision: unassessedDecision,
          };
      if (facts) duplicates.include(facts, review.decision);
      const warnings =
        facts &&
        data.platformTransactionId &&
        voidedIds.has(data.platformTransactionId) &&
        review.duplicateStatus !== "duplicate"
          ? [
              ...review.warnings,
              {
                code: "VOIDED_BEFORE",
                message: "Posted before and then voided. Importing posts it again",
              },
            ]
          : review.warnings;

      return {
        ...row,
        ...review,
        warnings,
        userId,
        batchId,
        rawData: parsed.rawData,
        normalizedData: data as unknown as Record<string, unknown>,
        validationErrors: cleaned.errors,
        resultTransactionId: null,
        resultCode: null,
        createdAt: now,
        updatedAt: now,
      };
    });

    source
      .delete(importItems)
      .where(ownedImportItems(userId, batchId))
      .run();
    for (const group of chunks(values, 100)) {
      source.insert(importItems).values(group).run();
    }
    return refreshImportBatchCounts(source, userId, batchId);
  }

  async function upload(userId: string, file: File) {
    const saved = await storage.saveBillFile(userId, file);

    try {
      const parsedFile = parseTabularFile({
        originalName: saved.record.originalName,
        mimeType: saved.record.mimeType,
        extension: saved.extension,
        bytes: saved.bytes,
      });
      const parser = resolveBillParser(parsedFile);
      const metadata = parser.metadata(parsedFile);
      const parsedItems = await parser.parse(parsedFile);

      if (!parsedItems.length) {
        throw new ImportServiceError("NO_DATA_ROWS", "No importable data rows found", 422);
      }
      if (parsedItems.length > 10_000) {
        throw new ImportServiceError("TOO_MANY_ROWS", "Maximum rows per import: 10,000 rows", 422);
      }

      const batchId = randomUUID();
      const now = new Date().toISOString();
      const counts = database.transaction((tx) => {
        tx.insert(importBatches)
          .values({
            id: batchId,
            userId,
            fileId: saved.record.id,
            source: parser.source,
            status: "reviewing",
            detectedHeaders: metadata.headers,
            fieldMapping: metadata.mapping,
            headerRowNumber: metadata.headerRowNumber,
            createdAt: now,
            updatedAt: now,
          })
          .run();
        return stageItems(tx, userId, batchId, parser.source, parsedItems);
      });

      return {
        batchId,
        source: parser.source,
        fileName: saved.record.originalName,
        ...counts,
      };
    } catch (error) {
      await storage.delete(userId, saved.record.id);

      if (error instanceof TabularFileError) {
        throw new ImportServiceError(error.code, error.message, 422);
      }
      if (error instanceof Error && error.message === "NO_SUPPORTED_HEADER") {
        throw new ImportServiceError(
          "NO_SUPPORTED_HEADER",
          "Cannot detect headers. Check that the file contains transaction details",
          422,
        );
      }
      throw error;
    }
  }

  async function updateMapping(
    userId: string,
    batchId: string,
    mapping: FieldMapping,
  ) {
    const batch = requireImportBatch(database, userId, batchId);
    if (batch.status !== "reviewing" || batch.source !== "other") {
      throw new ImportServiceError("BATCH_NOT_EDITABLE", "Field mapping cannot be changed for this batch", 409);
    }
    const headers = new Set(batch.detectedHeaders ?? []);
    if (Object.values(mapping).some((header) => !headers.has(header))) {
      throw new ImportServiceError("INVALID_MAPPING", "Field mapping contains unknown headers", 422);
    }

    const stored = await storage.read(userId, batch.fileId);
    const extension = stored.record.extension;
    if (extension !== "csv" && extension !== "xlsx") {
      throw new ImportServiceError("UNSUPPORTED_FILE_TYPE", "Unsupported file format", 422);
    }
    const parsedFile = parseTabularFile({
      originalName: stored.record.originalName,
      mimeType: stored.record.mimeType,
      extension,
      bytes: stored.bytes,
    });
    const parser = new GenericCsvBillParser(mapping);
    const metadata = parser.metadata(parsedFile);
    const parsedItems = await parser.parse(parsedFile);
    return database.transaction((tx) => {
      const acquired = tx
        .update(importBatches)
        .set({
          fieldMapping: metadata.mapping,
          detectedHeaders: metadata.headers,
          headerRowNumber: metadata.headerRowNumber,
          updatedAt: new Date().toISOString(),
        })
        .where(
          and(
            ownedImportBatch(userId, batchId),
            eq(importBatches.status, "reviewing"),
          ),
        )
        .returning({ id: importBatches.id })
        .all();
      if (!acquired.length) {
        throw new ImportServiceError(
          "BATCH_CHANGED",
          "Import batch status changed. Refresh and try again",
          409,
        );
      }
      return { batchId, ...stageItems(tx, userId, batchId, parser.source, parsedItems) };
    });
  }

  return { upload, updateMapping };
}
