import { ledgerCommandDigest } from "@/services/ledger-transaction/digest";

export type DuplicateAssessment = {
  status: "unique" | "possible_duplicate" | "duplicate";
  fingerprint: string;
  reasonCode: string | null;
  matchedTransactionId: string | null;
  matchedCandidateRef: string | null;
  algorithmVersion: number;
};

type DeduplicationAssessment = {
  status: DuplicateAssessment["status"];
  fingerprint: string;
  reasonCode: string | null;
  transactionId: string | null;
  matchedCandidateRef?: string | null;
  algorithmVersion: number;
};

type DuplicateOverride = {
  assessmentDigest: string;
  coversCohort?: boolean;
};

export function duplicateAssessmentDigest(assessment: DuplicateAssessment) {
  return ledgerCommandDigest(assessment);
}

export function toDuplicateAssessment(
  assessment: DeduplicationAssessment,
): DuplicateAssessment {
  return {
    status: assessment.status,
    fingerprint: assessment.fingerprint,
    reasonCode: assessment.reasonCode,
    matchedTransactionId: assessment.transactionId,
    matchedCandidateRef: assessment.matchedCandidateRef ?? null,
    algorithmVersion: assessment.algorithmVersion,
  };
}

/**
 * Whether a decision to post anyway still holds for a new assessment. One that
 * covers the cohort holds for any of its candidates, but a repeated platform ID
 * can never be posted twice. A posted match must be the one that was reviewed.
 */
export function overrideHolds(
  override: { assessmentDigest: string | null; coversCohort?: boolean },
  assessment: DuplicateAssessment,
) {
  if (override.coversCohort && assessment.matchedCandidateRef) {
    return assessment.status !== "duplicate" || assessment.reasonCode === "exact_fingerprint";
  }
  return (
    assessment.status !== "duplicate" &&
    override.assessmentDigest === duplicateAssessmentDigest(assessment)
  );
}

export function resolveReviewDecision(input: {
  valid: boolean;
  assessment: DuplicateAssessment;
  choice: "post" | "skip";
  override: DuplicateOverride | null;
}): "pending" | "duplicate" | "skipped" | "post" {
  if (!input.valid) return "pending";
  const overridden = input.override !== null && overrideHolds(input.override, input.assessment);
  if (input.assessment.status === "duplicate" && !overridden) return "duplicate";
  if (input.choice === "skip") return "skipped";
  return input.assessment.status === "unique" || overridden ? "post" : "pending";
}
