import { and, eq, gte, inArray, isNull, lte, ne, notExists, sql } from "drizzle-orm";
import { unionAll } from "drizzle-orm/sqlite-core";

import type { Database } from "@/db/client";
import {
  recurringExpenseOccurrences,
  transactions,
  users,
  transactionSupplementalEvidence,
  type transactionSources,
} from "@/db/schema";
import { calendarDate, shiftDay } from "@/services/recurring-expense-service/calendar";
import { createTransactionFingerprint } from "@/lib/fingerprint";
import { normalizeMerchantName } from "@/lib/merchant";
import { normalizeTransactionTime } from "@/lib/transaction-time";
import {
  SAME_MERCHANT_WINDOW_MS,
  UNCERTAIN_MERCHANT_WINDOW_MS,
  type CandidateCohort,
  type CohortCandidate,
} from "@/services/deduplication-service/cohort";

export type DeduplicationInput = {
  type: "expense" | "income" | "transfer" | "refund";
  amountMinor: number;
  currency: string;
  merchantName: string | null;
  description: string | null;
  transactionTime: string;
  source: (typeof transactionSources)[number];
  platformTransactionId: string | null;
};

type CheckOptions = {
  excludeTransactionId?: string;
  fromOccurrence?: boolean;
  skipRecurringRule?: boolean;
  /** Earlier candidates of the same confirmation, compared under the same rule. */
  cohort?: CandidateCohort;
  /** The user chose to post this candidate whatever it matches in the cohort. */
  kept?: boolean;
  /** The candidate is a row of a statement file, which can be imported twice. */
  statementRow?: boolean;
};

const deduplicationAlgorithmVersion = 5;

/** The normalized form of a candidate that the cohort indexes and compares. */
export function cohortCandidate(ref: string, input: DeduplicationInput): CohortCandidate {
  const transactionTime = normalizeTransactionTime(input.transactionTime);
  return {
    ref,
    type: input.type,
    amountMinor: input.amountMinor,
    currency: input.currency,
    merchantName: input.merchantName,
    normalizedMerchant: normalizeMerchantName(input.merchantName),
    transactionTime,
    source: input.source,
    platformTransactionId: input.platformTransactionId,
    fingerprint: createTransactionFingerprint({ ...input, transactionTime }),
  };
}

export function createDeduplicationService(database: Database) {
  function check(
    userId: string,
    input: DeduplicationInput,
    options: CheckOptions = {},
  ) {
    const candidate = cohortCandidate("", input);
    const { transactionTime, fingerprint } = candidate;
    const inCohort = options.cohort ? checkCohort(candidate, options.cohort) : null;

    if (input.platformTransactionId) {
      const supplementalMatch = database
        .select({
          transactionId: transactionSupplementalEvidence.transactionId,
          source: transactionSupplementalEvidence.source,
        })
        .from(transactionSupplementalEvidence)
        .innerJoin(
          transactions,
          eq(transactions.id, transactionSupplementalEvidence.transactionId),
        )
        .where(
          and(
            eq(transactionSupplementalEvidence.userId, userId),
            eq(
              transactionSupplementalEvidence.platformTransactionId,
              input.platformTransactionId,
            ),
            isNull(transactions.voidedAt),
          ),
        )
        .get();
      if (supplementalMatch) {
        return {
          status:
            supplementalMatch.source === input.source
              ? ("duplicate" as const)
              : ("possible_duplicate" as const),
          transactionId: supplementalMatch.transactionId,
          reason:
            supplementalMatch.source === input.source
              ? "Platform transaction ID is already linked as supplemental bill evidence"
              : "Platform transaction ID is linked to a transaction from another source",
          reasonCode:
            supplementalMatch.source === input.source
              ? ("same_platform_transaction_id" as const)
              : ("cross_source_platform_transaction_id" as const),
          algorithmVersion: deduplicationAlgorithmVersion,
          fingerprint,
        };
      }
      const platformMatches = database
        .select({ id: transactions.id, source: transactions.source })
        .from(transactions)
        .where(
          and(
            eq(transactions.userId, userId),
            isNull(transactions.voidedAt),
            options.excludeTransactionId
              ? ne(transactions.id, options.excludeTransactionId)
              : undefined,
            eq(transactions.platformTransactionId, input.platformTransactionId),
          ),
        )
        .orderBy(transactions.id)
        .all();
      const exactPlatform =
        platformMatches.find((match) => match.source === input.source) ??
        platformMatches[0];
      if (
        inCohort?.reasonCode === "same_platform_transaction_id" &&
        exactPlatform?.source !== input.source
      ) {
        return inCohort;
      }
      if (exactPlatform) {
        return {
          status:
            exactPlatform.source === input.source
              ? ("duplicate" as const)
              : ("possible_duplicate" as const),
          transactionId: exactPlatform.id,
          reason:
            exactPlatform.source === input.source
              ? "Identical platform transaction ID"
              : "Same platform transaction ID from different import sources",
          reasonCode:
            exactPlatform.source === input.source
              ? ("same_platform_transaction_id" as const)
              : ("cross_source_platform_transaction_id" as const),
          algorithmVersion: deduplicationAlgorithmVersion,
          fingerprint,
        };
      }
    }

    const sameFacts = checkFacts(userId, [{ ...input, transactionTime, fingerprint }], options)[0]!;
    const posted =
      sameFacts.status === "unique" && options.statementRow && !input.platformTransactionId
        ? (sameMoment(userId, candidate) ?? sameFacts)
        : sameFacts;
    // A posted match outranks a possible one in the cohort: whoever keeps the
    // candidate must have seen it. An exact copy is skipped without a question,
    // unless the candidate is kept and would post.
    if (!inCohort || posted.status === "duplicate") return posted;
    const copyIsSkipped =
      inCohort.status === "duplicate" &&
      !(options.kept && inCohort.reasonCode === "exact_fingerprint");
    return copyIsSkipped || posted.status === "unique" ? inCohort : posted;
  }

  /**
   * A statement row without an ID, such as one a spreadsheet shortened, is known
   * by its merchant. Once the user renames that, only the exact moment is left.
   */
  function sameMoment(userId: string, candidate: CohortCandidate) {
    const match = database
      .select({ id: transactions.id })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          isNull(transactions.voidedAt),
          eq(transactions.source, candidate.source),
          eq(transactions.type, candidate.type),
          eq(transactions.amountMinor, candidate.amountMinor),
          eq(transactions.currency, candidate.currency),
          eq(transactions.transactionTime, candidate.transactionTime),
        ),
      )
      .orderBy(transactions.id)
      .get();
    return match
      ? {
          status: "possible_duplicate" as const,
          transactionId: match.id,
          reason: "Same amount within 30 seconds; merchant or payment channel differs or is missing",
          reasonCode: "same_amount_uncertain_merchant_near_time" as const,
          algorithmVersion: deduplicationAlgorithmVersion,
          fingerprint: candidate.fingerprint,
        }
      : null;
  }

  /** Assesses a candidate against the cohort alone, without reading the ledger. */
  function checkCohort(candidate: CohortCandidate, cohort: CandidateCohort) {
    const { fingerprint } = candidate;
    const samePlatformId = cohort.samePlatformId(candidate);
    if (samePlatformId) {
      const sameSource = samePlatformId.source === candidate.source;
      return {
        status: sameSource ? ("duplicate" as const) : ("possible_duplicate" as const),
        transactionId: null,
        matchedCandidateRef: samePlatformId.ref,
        reason: sameSource
          ? "Identical platform transaction ID"
          : "Same platform transaction ID from different import sources",
        reasonCode: sameSource
          ? ("same_platform_transaction_id" as const)
          : ("cross_source_platform_transaction_id" as const),
        algorithmVersion: deduplicationAlgorithmVersion,
        fingerprint,
      };
    }
    const sameFingerprint = cohort.sameFingerprint(candidate);
    if (sameFingerprint) {
      return {
        status: "duplicate" as const,
        transactionId: null,
        matchedCandidateRef: sameFingerprint.ref,
        reason: "Identical source, amount, merchant, and time",
        reasonCode: "exact_fingerprint" as const,
        algorithmVersion: deduplicationAlgorithmVersion,
        fingerprint,
      };
    }
    const nearby = cohort.nearby(candidate).map((entry) => ({
      id: entry.ref,
      source: entry.source,
      merchantName: entry.merchantName,
      transactionTime: entry.transactionTime,
      // One confirmation holds captures or statement rows, never a pair of both.
      platformTransactionId: candidate.platformTransactionId,
      occurrenceId: null,
      timezone: "UTC",
    }));
    const { transactionId: matchedCandidateRef, ...assessment } = assessNearby(candidate, nearby);
    return { ...assessment, transactionId: null, matchedCandidateRef };
  }

  type FactCheck = Omit<DeduplicationInput, "description"> & { fingerprint: string };
  function unsettled() {
    return notExists(database.select({ id: recurringExpenseOccurrences.id }).from(recurringExpenseOccurrences)
      .where(eq(recurringExpenseOccurrences.resultTransactionId, transactions.id)));
  }

  type Nearby = Pick<typeof transactions.$inferSelect, "id" | "source" | "merchantName" | "transactionTime" | "platformTransactionId"> & { occurrenceId: string | null; timezone: string };

  function checkCaptures(userId: string, inputs: Omit<DeduplicationInput, "platformTransactionId">[]) {
    return checkFacts(userId, inputs.map((input) => ({
      ...input,
      platformTransactionId: null,
      transactionTime: normalizeTransactionTime(input.transactionTime),
      fingerprint: createTransactionFingerprint(input),
    })));
  }

  function checkFacts(userId: string, inputs: FactCheck[], options: CheckOptions = {}) {
    if (!inputs.length) return [];
    const active = and(
      eq(transactions.userId, userId),
      isNull(transactions.voidedAt),
      options.fromOccurrence ? unsettled() : undefined,
      options.excludeTransactionId ? ne(transactions.id, options.excludeTransactionId) : undefined,
    );
    const exact = database
      .select({ id: transactions.id, fingerprint: transactions.fingerprint })
      .from(transactions)
      .where(and(active, inArray(transactions.fingerprint, inputs.map((item) => item.fingerprint))))
      .orderBy(transactions.id)
      .all();
    const exactByFingerprint = new Map(exact.map((row) => [row.fingerprint, row.id]));
    const queries = inputs.flatMap((input, slot) => {
      if (exactByFingerprint.has(input.fingerprint)) return [];
      const time = Date.parse(input.transactionTime);
      // Four local dates can span more than 96 hours across a clock change.
      const windowMs = input.type === "expense" && !options.skipRecurringRule ? 5 * 86400_000 : SAME_MERCHANT_WINDOW_MS;
      return [database.select({
        occurrenceId: recurringExpenseOccurrences.id,
        timezone: users.timezone,
        slot: sql<number>`${slot}`.as("slot"),
        id: transactions.id,
        merchantName: transactions.merchantName,
        transactionTime: transactions.transactionTime,
        source: transactions.source,
        platformTransactionId: transactions.platformTransactionId,
        updatedAt: transactions.updatedAt,
      }).from(transactions).innerJoin(users, eq(users.id, transactions.userId)).leftJoin(recurringExpenseOccurrences, and(
        eq(recurringExpenseOccurrences.resultTransactionId, transactions.id),
        eq(recurringExpenseOccurrences.status, "posted"),
      )).where(and(
        active,
        eq(transactions.type, input.type),
        eq(transactions.amountMinor, input.amountMinor),
        eq(transactions.currency, input.currency),
        gte(transactions.transactionTime, new Date(time - windowMs).toISOString()),
        lte(transactions.transactionTime, new Date(time + windowMs).toISOString()),
      ))];
    });
    const nearby: Nearby[][] = inputs.map(() => []);
    if (queries.length) {
      const [first, second, ...rest] = queries;
      const query = second ? unionAll(first!, second, ...rest) : first!;
      // Newest first, so a payment recorded after a review usually replaces the
      // match that was reviewed. Only one match is reported per candidate.
      const rows = query.all().sort((left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id));
      for (const row of rows) nearby[row.slot]!.push(row);
    }
    return inputs.map((input, slot) => {
      const match = exactByFingerprint.get(input.fingerprint);
      if (match) {
        return {
          status: "duplicate" as const,
          transactionId: match,
          reason: "Identical source, amount, merchant, and time",
          reasonCode: "exact_fingerprint" as const,
          algorithmVersion: deduplicationAlgorithmVersion,
          fingerprint: input.fingerprint,
        };
      }
      return assessNearby(input, nearby[slot]!, options);
    });
  }

  function assessNearby(input: FactCheck, rows: Nearby[], options: CheckOptions = {}) {
    const { fingerprint } = input;
    const normalizedMerchant = normalizeMerchantName(input.merchantName);
    const time = Date.parse(input.transactionTime);
    const candidates = rows.filter((row) => Math.abs(Date.parse(row.transactionTime) - time) <= SAME_MERCHANT_WINDOW_MS);
    // Missing merchant data is uncertainty, not evidence of a new payment.
    // Never merge on this heuristic: preserve the second candidate for review.
    const possible = candidates.find((candidate) => {
      const otherMerchant = normalizeMerchantName(candidate.merchantName);
      if (normalizedMerchant && otherMerchant === normalizedMerchant) return true;
      const captureSources = ["alipay", "wechat", "cmb", "taobao", "pinduoduo", "jd", "pupu", "xianyu"];
      const near = Math.abs(new Date(candidate.transactionTime).getTime() - time) <= UNCERTAIN_MERCHANT_WINDOW_MS;
      return near && (
        !normalizedMerchant || !otherMerchant ||
        (input.source !== candidate.source && captureSources.includes(input.source) &&
          captureSources.includes(candidate.source))
      );
    });
    if (possible) {
      return {
        status: "possible_duplicate" as const,
        transactionId: possible.id,
        reason: normalizedMerchant && normalizeMerchantName(possible.merchantName) === normalizedMerchant
          ? "Same amount and merchant; transaction times differ by at most 5 minutes"
          : "Same amount within 30 seconds; merchant or payment channel differs or is missing",
        reasonCode: normalizedMerchant && normalizeMerchantName(possible.merchantName) === normalizedMerchant
          ? "same_amount_merchant_near_time" as const
          : "same_amount_uncertain_merchant_near_time" as const,
        algorithmVersion: deduplicationAlgorithmVersion,
        fingerprint,
      };
    }
    const bankPaymentMatch = input.type === "expense" && candidates.find((candidate) =>
      (input.source === "cmb" && ["alipay", "wechat"].includes(candidate.source)) ||
      (candidate.source === "cmb" && ["alipay", "wechat"].includes(input.source)),
    );
    if (bankPaymentMatch) {
      return {
        status: "possible_duplicate" as const,
        transactionId: bankPaymentMatch.id,
        reason: "A bank debit and payment-app transaction have the same amount within 5 minutes; merchant labels may differ",
        reasonCode: "bank_payment_near_time" as const,
        algorithmVersion: deduplicationAlgorithmVersion,
        fingerprint,
      };
    }

    // Only a statement row carries WeChat's transaction number. Alipay statements
    // complete their captures instead (bill enrichment).
    const captureStatementMatch = input.source === "wechat" && candidates.find((candidate) =>
      candidate.source === "wechat" && !candidate.platformTransactionId !== !input.platformTransactionId,
    );
    if (captureStatementMatch) {
      return {
        status: "possible_duplicate" as const,
        transactionId: captureStatementMatch.id,
        reason: "A phone capture and a WeChat statement row have the same amount within 5 minutes; merchant names may differ",
        reasonCode: "capture_statement_near_time" as const,
        algorithmVersion: deduplicationAlgorithmVersion,
        fingerprint,
      };
    }

    const recurring = !options.skipRecurringRule && input.type === "expense" && rows.find((row) => {
      if (!row.occurrenceId) return false;
      const date = calendarDate(new Date(time), row.timezone);
      const posted = calendarDate(new Date(row.transactionTime), row.timezone);
      return posted >= shiftDay(date, -3) && posted <= shiftDay(date, 3);
    });
    if (recurring) {
      return {
        status: "possible_duplicate" as const,
        transactionId: recurring.id,
        reason: "A fixed expense with this amount was posted within 3 days",
        reasonCode: "recurring_expense_near_date" as const,
        algorithmVersion: deduplicationAlgorithmVersion,
        fingerprint,
      };
    }

    return {
      status: "unique" as const,
      transactionId: null,
      reason: null,
      reasonCode: null,
      algorithmVersion: deduplicationAlgorithmVersion,
      fingerprint,
    };
  }

  return { check, checkCohort, checkCaptures };
}
