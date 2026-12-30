import { and, asc, sql } from "drizzle-orm";

import type { Database } from "@/db/client";
import { importItems } from "@/db/schema";
import { cohortCandidate, createDeduplicationService } from "@/services/deduplication-service";
import { createCandidateCohort } from "@/services/deduplication-service/cohort";
import {
  AMBIGUOUS_ROWS_REASON,
  AMBIGUOUS_TARGETS_REASON,
  isTargetEnrichment,
} from "@/services/import-service/alipay-enrichment";
import { ownedImportItem, ownedImportItems } from "@/services/import-service/state";
import type {
  BillEnrichmentData,
  ImportDecision,
  ImportWarning,
  NormalizedImportTransaction,
} from "@/services/import-service/types";
import {
  duplicateAssessmentDigest,
  overrideHolds,
  toDuplicateAssessment,
  type DuplicateAssessment,
} from "@/services/ledger-transaction/review-decision";

/**
 * What the user has said about a row. `keep` comes with the request being
 * handled, `kept` is an earlier answer that a new posted match can reopen.
 * `copy` is a row that was skipped as an exact copy: nobody was asked about it,
 * so it does not post by itself when its original changes.
 */
export type RowChoice = "none" | "skip" | "keep" | "kept" | "copy";

type AssessableData = NormalizedImportTransaction & {
  type: NonNullable<NormalizedImportTransaction["type"]>;
  amountMinor: number;
  transactionTime: string;
};

export type FileRow = {
  id: string;
  rowNumber: number;
  data: AssessableData;
  enrichmentData: BillEnrichmentData | null;
  warnings: ImportWarning[];
  duplicateAssessmentDigest: string | null;
};

type StoredRow = FileRow & {
  duplicateStatus: DuplicateAssessment["status"];
  duplicateTransactionId: string | null;
  decision: ImportDecision;
};

export function duplicateWarning(warnings: ImportWarning[]) {
  return warnings.find((warning) => warning.code === "DUPLICATE_MATCH");
}

function choiceOf(row: StoredRow): RowChoice {
  if (row.decision === "import_anyway") return "kept";
  if (duplicateWarning(row.warnings)?.autoSkipped) return "copy";
  return row.decision === "skip" ? "skip" : "none";
}

function ambiguityReason(enrichmentData: BillEnrichmentData | null) {
  if (enrichmentData?.status !== "ambiguous") return null;
  return enrichmentData.candidateTargetIds.length > 1
    ? AMBIGUOUS_TARGETS_REASON
    : AMBIGUOUS_ROWS_REASON;
}

function reviewDigest(assessment: DuplicateAssessment) {
  return assessment.status === "possible_duplicate" || assessment.matchedCandidateRef
    ? duplicateAssessmentDigest(assessment)
    : null;
}

/**
 * Walks the rows of one statement in file order and assesses each against the
 * ledger and the earlier rows that will be posted.
 */
export function createFileDuplicateReview(database: Database, userId: string) {
  const deduplication = createDeduplicationService(database);
  const cohort = createCandidateCohort();
  const rowNumbers = new Map<string, number>();

  function candidateOf(row: Pick<FileRow, "id" | "data">) {
    return cohortCandidate(row.id, row.data);
  }

  function assess(row: FileRow, choice: RowChoice, compareWithFile = true) {
    const result = deduplication.check(
      userId,
      row.data,
      { statementRow: true, ...(compareWithFile ? { cohort, kept: choice === "kept" } : {}) },
    );
    const assessment = toDuplicateAssessment(result);
    const digest = reviewDigest(assessment);
    const keptHolds =
      choice === "kept" &&
      (assessment.status === "unique" ||
        overrideHolds(
          { assessmentDigest: row.duplicateAssessmentDigest, coversCohort: true },
          assessment,
        ));
    const reason =
      assessment.status === "unique" ? ambiguityReason(row.enrichmentData) : result.reason;
    const status = !reason
      ? ("unique" as const)
      : assessment.status === "duplicate" && !keptHolds
        ? ("duplicate" as const)
        : ("possible_duplicate" as const);
    const undecided: Record<typeof status, ImportDecision> = {
      unique: choice === "copy" ? "skip" : "import",
      possible_duplicate: choice === "keep" ? "import_anyway" : "pending",
      duplicate: "skip",
    };
    const decision =
      choice === "skip" ? "skip" : keptHolds ? "import_anyway" : undecided[status];
    const matchedRow = assessment.matchedCandidateRef;
    const copiedRow =
      choice === "copy" && !reason ? duplicateWarning(row.warnings)?.matchedRowNumber : undefined;
    return {
      duplicateStatus: status,
      duplicateTransactionId: assessment.matchedTransactionId,
      duplicateAssessmentDigest: digest,
      warnings: [
        ...row.warnings.filter(
          (warning) => warning.code !== "DUPLICATE_MATCH" && warning.code !== "COPY_SKIPPED",
        ),
        ...(copiedRow
          ? [
              {
                code: "COPY_SKIPPED",
                message: `Skipped as identical to batch row ${copiedRow}. Import it if it is a separate payment`,
              },
            ]
          : []),
        ...(reason
          ? [
              {
                code: "DUPLICATE_MATCH",
                message: !matchedRow
                  ? reason
                  : assessment.status === "duplicate"
                    ? "Identical to an earlier record in this batch"
                    : `May match batch row ${rowNumbers.get(matchedRow)} as the same transaction`,
                ...(matchedRow
                  ? { matchedItemId: matchedRow, matchedRowNumber: rowNumbers.get(matchedRow) }
                  : {}),
                ...(choice === "copy" || (status === "duplicate" && choice !== "skip")
                  ? { autoSkipped: true }
                  : {}),
              },
            ]
          : []),
      ],
      decision,
    };
  }

  /** Later rows are compared with this one if it is going to be posted. */
  function include(row: FileRow, decision: ImportDecision) {
    if (decision === "skip" || isTargetEnrichment(row.enrichmentData)) return;
    rowNumbers.set(row.id, row.rowNumber);
    cohort.add(candidateOf(row));
  }

  /**
   * Any other row with this one's platform ID is a copy of it, wherever it is
   * listed, so it is added before the first row is assessed.
   */
  function includeEnriching(row: Pick<FileRow, "id" | "rowNumber" | "data">) {
    rowNumbers.set(row.id, row.rowNumber);
    cohort.addCompleting(candidateOf(row));
  }

  /** Whether the stored result no longer agrees with the earlier rows. */
  function isStale(row: StoredRow) {
    if (isTargetEnrichment(row.enrichmentData)) return false;
    const assessment = toDuplicateAssessment(
      deduplication.checkCohort(candidateOf(row), cohort),
    );
    if (row.duplicateTransactionId) {
      return assessment.status === "duplicate" && row.duplicateStatus !== "duplicate";
    }
    const storedMatch = duplicateWarning(row.warnings)?.matchedItemId ?? null;
    if (choiceOf(row) === "skip" && !storedMatch) return false;
    return (
      storedMatch !== assessment.matchedCandidateRef ||
      row.duplicateAssessmentDigest !== reviewDigest(assessment)
    );
  }

  return { assess, include, includeEnriching, isStale };
}

const factsKey = sql<string>`json_extract(${importItems.normalizedData}, '$.type') || '|' || json_extract(${importItems.normalizedData}, '$.amountMinor') || '|' || json_extract(${importItems.normalizedData}, '$.currency')`;
const platformId = sql<string>`json_extract(${importItems.normalizedData}, '$.platformTransactionId')`;

/**
 * The valid rows that `seeds` can affect: rows with the same type, amount and
 * currency or the same platform ID, and the rows those can affect in turn.
 */
function affectedRows(
  database: Database,
  userId: string,
  batchId: string,
  seeds: NormalizedImportTransaction[],
): StoredRow[] {
  const facts = new Set<string>();
  const platformIds = new Set<string>();
  const reach = (data: NormalizedImportTransaction) => {
    facts.add(`${data.type}|${data.amountMinor}|${data.currency}`);
    if (data.platformTransactionId) platformIds.add(data.platformTransactionId);
  };
  seeds.forEach(reach);
  for (;;) {
    const reached = facts.size + platformIds.size;
    const rows = database
      .select({
        id: importItems.id,
        rowNumber: importItems.rowNumber,
        data: importItems.normalizedData,
        enrichmentData: importItems.enrichmentData,
        warnings: importItems.warnings,
        duplicateStatus: importItems.duplicateStatus,
        duplicateTransactionId: importItems.duplicateTransactionId,
        duplicateAssessmentDigest: importItems.duplicateAssessmentDigest,
        decision: importItems.decision,
      })
      .from(importItems)
      .where(
        and(
          ownedImportItems(userId, batchId),
          sql`json_array_length(${importItems.validationErrors}) = 0`,
          sql`(${factsKey} in (select value from json_each(${JSON.stringify([...facts])}))
            or ${platformId} in (select value from json_each(${JSON.stringify([...platformIds])})))`,
        ),
      )
      .orderBy(asc(importItems.rowNumber))
      .all()
      .map((row) => ({ ...row, data: row.data as AssessableData }));
    for (const row of rows) reach(row.data);
    if (facts.size + platformIds.size === reached) return rows;
  }
}

/** Whether another row of the batch already enriches a captured payment with this platform ID. */
export function isEnrichedByAnotherRow(
  database: Database,
  userId: string,
  batchId: string,
  itemId: string,
  data: NormalizedImportTransaction,
) {
  return affectedRows(database, userId, batchId, [data]).some(
    (row) =>
      row.id !== itemId &&
      row.decision !== "skip" &&
      isTargetEnrichment(row.enrichmentData) &&
      Boolean(data.platformTransactionId) &&
      row.data.platformTransactionId === data.platformTransactionId &&
      row.data.source === data.source,
  );
}

/**
 * Brings the duplicate results of a batch up to date after one row changed.
 * `seeds` holds the row's data before and after the change. `reassess` names a
 * row whose own result is recomputed for a choice the user just made.
 */
export function refreshFileDuplicates(
  database: Database,
  userId: string,
  batchId: string,
  seeds: NormalizedImportTransaction[],
  reassess?: { itemId: string; choice: RowChoice },
) {
  const review = createFileDuplicateReview(database, userId);
  const updatedAt = new Date().toISOString();
  const rows = affectedRows(database, userId, batchId, seeds);
  for (const row of rows) {
    if (isTargetEnrichment(row.enrichmentData) && row.decision !== "skip") {
      review.includeEnriching(row);
    }
  }
  for (const row of rows) {
    let decision = row.decision;
    const requested = reassess?.itemId === row.id;
    if (requested || review.isStale(row)) {
      const result = review.assess(row, requested ? reassess.choice : choiceOf(row));
      database
        .update(importItems)
        .set({ ...result, updatedAt })
        .where(ownedImportItem(userId, batchId, row.id))
        .run();
      decision = result.decision;
    }
    review.include(row, decision);
  }
}
