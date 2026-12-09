import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  duplicateAssessmentDigest,
  resolveReviewDecision,
  toDuplicateAssessment,
  type DuplicateAssessment,
} from "@/services/ledger-transaction/review-decision";

describe("Ledger Review Decision", () => {
  const possibleDuplicate: DuplicateAssessment = {
    status: "possible_duplicate",
    fingerprint: "candidate-fingerprint",
    reasonCode: "same_amount_merchant_near_time",
    matchedTransactionId: "existing-transaction",
    matchedCandidateRef: null,
    algorithmVersion: 1,
  };

  it("only posts a Possible Duplicate with an override bound to its exact assessment", () => {
    const matchingDigest = duplicateAssessmentDigest(possibleDuplicate);

    expect(
      resolveReviewDecision({
        valid: true,
        assessment: possibleDuplicate,
        choice: "post",
        override: null,
      }),
    ).toBe("pending");
    expect(
      resolveReviewDecision({
        valid: true,
        assessment: possibleDuplicate,
        choice: "post",
        override: { assessmentDigest: "stale-assessment" },
      }),
    ).toBe("pending");
    expect(
      resolveReviewDecision({
        valid: true,
        assessment: possibleDuplicate,
        choice: "post",
        override: { assessmentDigest: matchingDigest },
      }),
    ).toBe("post");
  });

  it("digests an assessment as SHA-256 of its canonical JSON so stored digests stay valid", () => {
    const canonical =
      '{"algorithmVersion":1,"fingerprint":"candidate-fingerprint","matchedCandidateRef":null,' +
      '"matchedTransactionId":"existing-transaction","reasonCode":"same_amount_merchant_near_time",' +
      '"status":"possible_duplicate"}';

    expect(duplicateAssessmentDigest(possibleDuplicate)).toBe(
      createHash("sha256").update(canonical).digest("hex"),
    );
  });

  it("keeps an invalid candidate pending whatever the assessment and choice", () => {
    for (const choice of ["post", "skip"] as const) {
      expect(
        resolveReviewDecision({
          valid: false,
          assessment: { ...possibleDuplicate, status: "unique", reasonCode: null },
          choice,
          override: null,
        }),
      ).toBe("pending");
    }
  });

  it("links an exact Duplicate whatever the user chose", () => {
    const duplicate: DuplicateAssessment = {
      ...possibleDuplicate,
      status: "duplicate",
      reasonCode: "exact_fingerprint",
    };

    for (const choice of ["post", "skip"] as const) {
      expect(
        resolveReviewDecision({
          valid: true,
          assessment: duplicate,
          choice,
          override: null,
        }),
      ).toBe("duplicate");
    }
  });

  it("skips a unique or Possible Duplicate candidate the user chose to skip", () => {
    for (const assessment of [
      { ...possibleDuplicate, status: "unique" as const, reasonCode: null },
      possibleDuplicate,
    ]) {
      expect(
        resolveReviewDecision({
          valid: true,
          assessment,
          choice: "skip",
          override: { assessmentDigest: duplicateAssessmentDigest(assessment) },
        }),
      ).toBe("skipped");
    }
  });

  it("preserves the deduplication facts that bind a Possible Duplicate override", () => {
    expect(
      toDuplicateAssessment({
        status: "possible_duplicate",
        fingerprint: "candidate-fingerprint",
        reasonCode: "same_amount_merchant_near_time",
        transactionId: "existing-transaction",
        algorithmVersion: 1,
      }),
    ).toEqual(possibleDuplicate);
  });
});
