import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect } from "vitest";

import type { Database } from "@/db/client";
import { transactions } from "@/db/schema";
import { createTransactionFingerprint } from "@/lib/fingerprint";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import { ImportServiceError, type createImportService } from "@/services/import-service";

export const alipayHeader = [
  "Alipay transaction details",
  "Alipay transaction ID,Transaction creation time,Counterparty,Item name,Amount (CNY),Income/Expense,Transaction status,Payment method",
];

export function alipayCsv(rows: string[]) {
  return [...alipayHeader, ...rows].join("\n");
}

export function validRow(id: string, time: string, merchant: string, amount: string) {
  return `${id},${time},${merchant},Item,${amount},Expense,Transaction successful,Alipay balance`;
}

/** Points file storage at a temporary folder and returns the function that removes it. */
export async function useTemporaryStorage() {
  const storageRoot = await mkdtemp(path.join(tmpdir(), "zowl-import-"));
  process.env.FILE_STORAGE_ROOT = storageRoot;
  return async () => {
    await rm(storageRoot, { recursive: true, force: true });
    delete process.env.FILE_STORAGE_ROOT;
  };
}

export async function stageRows(
  service: ReturnType<typeof createImportService>,
  userId: string,
  rows: string[],
) {
  const { batchId } = await service.upload(
    userId,
    new File([alipayCsv(rows)], "statement.csv", { type: "text/csv" }),
  );
  return { batchId, items: service.getReview(userId, batchId).items };
}

/** A posted transaction in the user's "food" category. */
export function insertTransaction(
  db: Database,
  userId: string,
  id: string,
  {
    platformTransactionId = null,
    type = "expense",
    ...facts
  }: {
    source: "alipay" | "wechat" | "other" | "manual";
    type?: "expense" | "income";
    amountMinor: number;
    merchantName: string | null;
    transactionTime: string;
    platformTransactionId?: string | null;
  },
) {
  const fingerprintInput = { ...facts, type, currency: "CNY" };
  db.insert(transactions)
    .values({
      id,
      userId,
      ...fingerprintInput,
      platformTransactionId,
      categoryId: "food",
      createdAt: facts.transactionTime,
      updatedAt: facts.transactionTime,
      fingerprint: createTransactionFingerprint(fingerprintInput),
      duplicateStatus: "unique",
      needsReview: false,
    })
    .run();
}

function localized(error: unknown) {
  expect(error).toBeInstanceOf(ImportServiceError);
  const { code, status, message } = error as ImportServiceError;
  return { code, status, message: localizeServerMessage(message, "zh") };
}

/** The import error `action` throws, with its message as a Chinese user reads it. */
export function refusal(action: () => unknown) {
  try {
    action();
  } catch (error) {
    return localized(error);
  }
  throw new Error("expected the action to be refused");
}

export async function rejection(action: Promise<unknown>) {
  return localized(
    await action.then(
      () => new Error("expected a rejection"),
      (error: unknown) => error,
    ),
  );
}
