import { randomUUID } from "node:crypto";

import { and, asc, eq } from "drizzle-orm";

import type { Database } from "@/db/client";
import {
  postingConfirmationItems,
  postingConfirmations,
  transactionRevisions,
  transactions,
} from "@/db/schema";
import { cohortCandidate, createDeduplicationService } from "@/services/deduplication-service";
import { createCandidateCohort } from "@/services/deduplication-service/cohort";
import { ledgerCommandDigest } from "@/services/ledger-transaction/digest";
import { LedgerTransactionError } from "@/services/ledger-transaction/error";
import {
  duplicateAssessmentDigest,
  resolveReviewDecision,
  toDuplicateAssessment,
} from "@/services/ledger-transaction/review-decision";
import {
  postingConfirmationCommandSchema,
  type PostingConfirmationCommand,
} from "@/services/ledger-transaction/schema";
import { assertSourceReference } from "@/services/ledger-transaction/source-reference";
import type {
  ConfirmationOutcome,
  ConfirmationOutcomeItem,
  NeedsReviewItem,
} from "@/services/ledger-transaction/types";
import {
  ledgerCategoryIssue,
  platformTransactionId,
  transactionSource,
} from "@/services/ledger-transaction/validation";

class NeedsReviewSignal extends Error {
  constructor(readonly items: NeedsReviewItem[]) {
    super();
  }
}

export function createPostingCommand(database: Database) {
  function confirmPosting(
    userId: string,
    input: PostingConfirmationCommand,
  ): ConfirmationOutcome {
    const command = postingConfirmationCommandSchema.parse(input);
    const commandDigest = ledgerCommandDigest({
      version: command.identity.version,
      items: command.items,
    });

    try {
      return database.transaction((transaction) => {
      const existing = transaction
        .select({
          id: postingConfirmations.id,
          commandDigest: postingConfirmations.commandDigest,
        })
        .from(postingConfirmations)
        .where(
          and(
            eq(postingConfirmations.userId, userId),
            eq(postingConfirmations.confirmationId, command.identity.id),
          ),
        )
        .get();
      if (existing) {
        if (existing.commandDigest !== commandDigest) {
          throw new LedgerTransactionError(
            "IDEMPOTENCY_CONFLICT",
            "This confirmation identity is bound to different candidates or decisions",
            409,
          );
        }
        const rows = transaction
          .select({
            sourceItemRef: postingConfirmationItems.sourceItemRef,
            outcome: postingConfirmationItems.outcome,
            resultTransactionId: postingConfirmationItems.resultTransactionId,
            matchedTransactionId: postingConfirmationItems.matchedTransactionId,
            matchedCandidateRef: postingConfirmationItems.matchedCandidateRef,
            revisionId: postingConfirmationItems.resultRevisionId,
          })
          .from(postingConfirmationItems)
          .where(
            eq(postingConfirmationItems.confirmationRowId, existing.id),
          )
          .orderBy(asc(postingConfirmationItems.ordinal))
          .all();
        const postedTransactionIdByCandidateRef = new Map(
          rows.map((row) => [row.sourceItemRef, row.resultTransactionId]),
        );
        const items = rows.map(
          ({
            resultTransactionId,
            matchedTransactionId,
            matchedCandidateRef,
            ...item
          }) => ({
            ...item,
            transactionId:
              item.outcome !== "duplicate"
                ? resultTransactionId
                : matchedCandidateRef
                  ? (postedTransactionIdByCandidateRef.get(matchedCandidateRef) ?? null)
                  : matchedTransactionId,
          }),
        );
        return {
          status: "completed" as const,
          confirmationId: command.identity.id,
          items,
        };
      }

      const now = new Date().toISOString();
      const confirmationRowId = randomUUID();
      transaction
        .insert(postingConfirmations)
        .values({
          id: confirmationRowId,
          userId,
          confirmationId: command.identity.id,
          version: command.identity.version,
          commandDigest,
          status: "committing",
          createdAt: now,
        })
        .run();

      const deduplication = createDeduplicationService(transaction);
      const cohort = createCandidateCohort();
      const reviews: NeedsReviewItem[] = [];
      // Every item is assessed before any is written: the ledger then holds only
      // earlier transactions, and one attempt reports all that need review.
      const assessedItems = command.items.map((item) => {
        assertSourceReference(transaction, userId, item);
        const { facts, provenance } = item.candidate;
        const source = transactionSource(provenance);
        const fromOccurrence = provenance.kind === "recurring_expense";
        const candidate = {
          type: facts.type,
          amountMinor: facts.amountMinor,
          currency: facts.currency,
          merchantName: facts.merchantName,
          description: facts.description,
          transactionTime: facts.transactionTime,
          source,
          platformTransactionId: platformTransactionId(provenance),
        };
        const assessment = deduplication.check(userId, candidate, {
          fromOccurrence,
          skipRecurringRule: fromOccurrence,
          cohort,
          kept: item.duplicateOverride?.coversCohort,
          statementRow: provenance.kind === "file_import",
        });
        const assessmentSnapshot = toDuplicateAssessment(assessment);
        const categoryIssue =
          item.decision === "skip"
            ? null
            : ledgerCategoryIssue(
                transaction,
                userId,
                facts.categoryId,
                facts.type,
              );
        const reviewDecision = resolveReviewDecision({
          valid: !categoryIssue,
          assessment: assessmentSnapshot,
          choice: item.decision,
          override: item.duplicateOverride ?? null,
        });
        if (reviewDecision === "pending") {
          reviews.push({
            sourceItemRef: item.sourceItemRef,
            assessment: categoryIssue ? null : assessmentSnapshot,
            assessmentDigest: categoryIssue
              ? null
              : duplicateAssessmentDigest(assessmentSnapshot),
            validationIssues: categoryIssue ? [categoryIssue] : [],
          });
        }
        if (reviewDecision === "pending" || reviewDecision === "post") {
          cohort.add(cohortCandidate(item.sourceItemRef, candidate));
        }
        return { item, source, assessment, assessmentSnapshot, reviewDecision };
      });
      if (reviews.length) throw new NeedsReviewSignal(reviews);

      const outcomes: ConfirmationOutcomeItem[] = [];
      const transactionIdByCandidateRef = new Map<string | null, string>();
      for (const [index, assessed] of assessedItems.entries()) {
        const { item, source, assessment, assessmentSnapshot, reviewDecision } = assessed;
        const { facts, provenance } = item.candidate;
        const record = (
          outcome: ConfirmationOutcomeItem["outcome"],
          posted: { transactionId: string; revisionId: string } | null = null,
        ) => {
          transaction
            .insert(postingConfirmationItems)
            .values({
              id: randomUUID(),
              confirmationRowId,
              userId,
              ordinal: index + 1,
              sourceKind: provenance.kind,
              sourceItemRef: item.sourceItemRef,
              candidateDigest: ledgerCommandDigest(item.candidate),
              decision: item.decision,
              assessmentStatus: assessment.status,
              reasonCode: assessmentSnapshot.reasonCode,
              matchedTransactionId: assessmentSnapshot.matchedTransactionId,
              matchedCandidateRef: assessmentSnapshot.matchedCandidateRef,
              fingerprint: assessment.fingerprint,
              algorithmVersion: assessmentSnapshot.algorithmVersion,
              overrideDigest: posted
                ? (item.duplicateOverride?.assessmentDigest ?? null)
                : null,
              outcome,
              resultTransactionId: posted?.transactionId ?? null,
              resultRevisionId: posted?.revisionId ?? null,
              createdAt: now,
            })
            .run();
          outcomes.push({
            sourceItemRef: item.sourceItemRef,
            outcome,
            transactionId:
              outcome === "duplicate"
                ? (transactionIdByCandidateRef.get(assessmentSnapshot.matchedCandidateRef) ??
                  assessment.transactionId)
                : (posted?.transactionId ?? null),
            revisionId: posted?.revisionId ?? null,
          });
        };
        if (reviewDecision === "duplicate" || reviewDecision === "skipped") {
          record(reviewDecision);
          continue;
        }

        const transactionId = randomUUID();
        const revisionId = randomUUID();
        transaction
          .insert(transactions)
          .values({
            id: transactionId,
            userId,
            ...facts,
            createdAt: now,
            updatedAt: now,
            source,
            platformTransactionId: platformTransactionId(provenance),
            status:
              "platformStatus" in provenance ? provenance.platformStatus : null,
            originalFileId:
              provenance.kind === "file_import" ||
              provenance.kind === "screenshot_recognition"
                ? provenance.fileId
                : null,
            importBatchId:
              provenance.kind === "file_import" ? provenance.batchId : null,
            fingerprint: assessment.fingerprint,
            duplicateStatus: assessment.status,
            recognitionConfidence:
              provenance.kind === "screenshot_recognition" ||
              provenance.kind === "notification_capture" ||
              provenance.kind === "payment_page_capture"
                ? provenance.confidenceBasisPoints
                : null,
            needsReview: false,
            currentRevisionId: revisionId,
            revisionNumber: 1,
            voidedAt: null,
          })
          .run();
        transaction
          .insert(transactionRevisions)
          .values({
            id: revisionId,
            transactionId,
            userId,
            revisionNumber: 1,
            kind: "posting",
            factsSnapshot: facts,
            provenanceSnapshot: provenance,
            actorUserId: userId,
            confirmationRowId,
            operationId: null,
            commandDigest,
            duplicateAssessment: assessmentSnapshot,
            duplicateOverride: item.duplicateOverride ?? null,
            createdAt: now,
          })
          .run();
        record("posted", { transactionId, revisionId });
        transactionIdByCandidateRef.set(item.sourceItemRef, transactionId);
      }

      transaction
        .update(postingConfirmations)
        .set({
          status: "completed",
          postedCount: outcomes.filter((item) => item.outcome === "posted").length,
          duplicateCount: outcomes.filter((item) => item.outcome === "duplicate").length,
          skippedCount: outcomes.filter((item) => item.outcome === "skipped").length,
          completedAt: now,
        })
        .where(eq(postingConfirmations.id, confirmationRowId))
        .run();

        return {
          status: "completed" as const,
          confirmationId: command.identity.id,
          items: outcomes,
        };
      });
    } catch (error) {
      if (error instanceof NeedsReviewSignal) {
        return {
          status: "needs_review",
          confirmationId: command.identity.id,
          items: error.items,
        };
      }
      throw error;
    }
  }

  return { confirmPosting };
}
