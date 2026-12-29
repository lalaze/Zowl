import { and, eq, gte, inArray, isNull, lte, ne, notExists, sql } from "drizzle-orm";
import { unionAll } from "drizzle-orm/sqlite-core";

import { db, type Database } from "@/db/client";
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
};

export const deduplicationAlgorithmVersion = 4;

export function createDeduplicationService(database: Database = db) {
  let supplementalEvidenceTableExists = false;

  function hasSupplementalEvidenceTable() {
    if (supplementalEvidenceTableExists) return true;
    const exists = Boolean(
      database.get<{ name: string }>(
        sql`select name from sqlite_master where type = 'table' and name = 'transaction_supplemental_evidence'`,
      ),
    );
    if (exists) supplementalEvidenceTableExists = true;
    return exists;
  }

  function check(
    userId: string,
    input: DeduplicationInput,
    options: CheckOptions = {},
  ) {
    const transactionTime = normalizeTransactionTime(input.transactionTime);
    const fingerprint = createTransactionFingerprint({
      ...input,
      transactionTime,
    });

    if (input.platformTransactionId) {
      const supplementalMatch = hasSupplementalEvidenceTable()
        ? database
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
            .get()
        : null;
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
        .all();
      const exactPlatform =
        platformMatches.find((match) => match.source === input.source) ??
        platformMatches[0];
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

    return checkFacts(userId, [{ ...input, transactionTime, fingerprint }], options)[0]!;
  }

  type FactCheck = Omit<DeduplicationInput, "platformTransactionId"> & { fingerprint: string };
  function unsettled() {
    return notExists(database.select({ id: recurringExpenseOccurrences.id }).from(recurringExpenseOccurrences)
      .where(eq(recurringExpenseOccurrences.resultTransactionId, transactions.id)));
  }

  type Nearby = Pick<typeof transactions.$inferSelect, "id" | "source" | "merchantName" | "transactionTime"> & { occurrenceId: string | null; timezone: string };

  function checkCaptures(userId: string, inputs: Omit<DeduplicationInput, "platformTransactionId">[]) {
    return checkFacts(userId, inputs.map((input) => ({
      ...input,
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
      const windowMs = input.type === "expense" && !options.skipRecurringRule ? 5 * 86400_000 : 300_000;
      return [database.select({
        occurrenceId: recurringExpenseOccurrences.id,
        timezone: users.timezone,
        slot: sql<number>`${slot}`.as("slot"),
        id: transactions.id,
        merchantName: transactions.merchantName,
        transactionTime: transactions.transactionTime,
        source: transactions.source,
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
      for (const row of query.all()) nearby[row.slot]!.push(row);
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

  function assessNearby(input: FactCheck, rows: Nearby[], options: CheckOptions) {
    const { fingerprint } = input;
    const normalizedMerchant = normalizeMerchantName(input.merchantName);
    const time = Date.parse(input.transactionTime);
    const candidates = rows.filter((row) => Math.abs(Date.parse(row.transactionTime) - time) <= 300_000);
    // Missing merchant data is uncertainty, not evidence of a new payment.
    // Never merge on this heuristic: preserve the second candidate for review.
    const possible = candidates.find((candidate) => {
      const otherMerchant = normalizeMerchantName(candidate.merchantName);
      if (normalizedMerchant && otherMerchant === normalizedMerchant) return true;
      const captureSources = ["alipay", "wechat", "cmb", "taobao", "pinduoduo", "jd", "pupu", "xianyu"];
      const near = Math.abs(new Date(candidate.transactionTime).getTime() - time) <= 30_000;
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

  return { check, checkCaptures };
}

export const deduplicationService = createDeduplicationService();
