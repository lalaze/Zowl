import { and, eq, isNotNull, sql } from "drizzle-orm";

import type { Database } from "@/db/client";
import {
  importBatches,
  importItems,
  transactionRevisions,
  transactions,
  transactionSupplementalEvidence,
} from "@/db/schema";
import { isTargetEnrichment } from "@/services/import-service/alipay-enrichment";
import { getImportBatchRow } from "@/services/import-service/state";
import { paymentKey, statementPayment } from "@/services/import-service/statement-payment";
import type { ImportWarning, NormalizedImportTransaction } from "@/services/import-service/types";

type Item = typeof importItems.$inferSelect;

const voidedBefore: ImportWarning = {
  code: "VOIDED_BEFORE",
  message: "Posted before and then voided. Importing posts it again",
};

/**
 * Adds a note to the rows whose payment was posted before and then voided. The
 * note is computed whenever rows are read, so an edit or a later void cannot
 * leave it out of date.
 */
export function withVoidedNotes<T extends Item>(
  database: Database,
  userId: string,
  batchId: string,
  items: T[],
): T[] {
  const batch = getImportBatchRow(database, userId, batchId);
  if (batch?.status !== "reviewing") return items;
  const idOf = (item: Item) =>
    (item.normalizedData as NormalizedImportTransaction | null)?.platformTransactionId;
  const wanted = JSON.stringify(items.map(idOf).filter(Boolean));
  const voided = and(
    eq(transactions.userId, userId),
    isNotNull(transactions.voidedAt),
  );
  const posted = database
    .select({
      id: transactions.platformTransactionId,
      facts: transactionRevisions.factsSnapshot,
      rawData: importItems.rawData,
      mapping: importBatches.fieldMapping,
    })
    .from(transactions)
    .leftJoin(transactionRevisions, eq(transactionRevisions.transactionId, transactions.id))
    .leftJoin(
      importItems,
      eq(importItems.id, sql`json_extract(${transactionRevisions.provenanceSnapshot}, '$.importItemId')`),
    )
    .leftJoin(importBatches, eq(importBatches.id, importItems.batchId))
    .where(
      and(
        voided,
        eq(transactions.source, batch.source),
        sql`${transactions.platformTransactionId} in (select value from json_each(${wanted}))`,
      ),
    )
    .all();
  const enriched = database
    .select({ id: transactionSupplementalEvidence.platformTransactionId })
    .from(transactionSupplementalEvidence)
    .innerJoin(transactions, eq(transactions.id, transactionSupplementalEvidence.transactionId))
    .where(
      and(
        voided,
        eq(transactionSupplementalEvidence.source, batch.source),
        sql`${transactionSupplementalEvidence.platformTransactionId} in (select value from json_each(${wanted}))`,
      ),
    )
    .all();
  const ids = new Set([...posted, ...enriched].map(({ id }) => id));
  // A generic statement can number its rows from 1 again, so there an ID names
  // a payment only together with its amount and time, then or now.
  const payments = new Set(
    batch.source !== "other"
      ? []
      : posted.flatMap(({ id, facts, rawData, mapping }) =>
          [facts, rawData && statementPayment(rawData, mapping)]
            .map((payment) => payment && paymentKey(payment))
            .filter(Boolean)
            .map((key) => `${id}|${key}`),
        ),
  );

  return items.map((item) => {
    const id = idOf(item);
    if (!id || !ids.has(id) || item.duplicateStatus === "duplicate" || isTargetEnrichment(item.enrichmentData)) {
      return item;
    }
    const samePayment =
      batch.source !== "other" ||
      [item.normalizedData as NormalizedImportTransaction, statementPayment(item.rawData, batch.fieldMapping)].some(
        (payment) => payments.has(`${id}|${paymentKey(payment)}`),
      );
    return samePayment ? { ...item, warnings: [...item.warnings, voidedBefore] } : item;
  });
}
