import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import {
  categories,
  importBatches,
  notificationCaptures,
  postingConfirmations,
  recognitionJobs,
  recurringExpenseOccurrences,
  recurringExpenses,
  transactionRevisions,
  transactions,
  users,
} from "@/db/schema";
import { categoryKindSupportsTransaction } from "@/lib/category-kind";
import { defaultCategoryRows } from "@/lib/default-categories";
import { normalizeMerchantName } from "@/lib/merchant";
import { minorToDecimal } from "@/lib/money";
import type { AiCategorizationRuntime } from "@/services/ai-categorization-service";
import { createCategoryManagementService } from "@/services/category-management-service";
import { createLocalFileStorage } from "@/services/file-storage-service";
import { createImportService } from "@/services/import-service";
import { createLedgerTransactionService } from "@/services/ledger-transaction";
import { createTransactionAmendmentAdapter } from "@/services/ledger-transaction/amendment-adapter";
import { createManualPostingAdapter } from "@/services/ledger-transaction/manual-adapter";
import { createNotificationCaptureService } from "@/services/notification-capture-service";
import { packageForPlatform } from "@/services/notification-capture-service/platforms";
import { createRecurringExpenseService } from "@/services/recurring-expense-service";
import { calendarDate } from "@/services/recurring-expense-service/calendar";
import { createStatisticsService } from "@/services/statistics-service";
import { calculateMonthChange } from "@/services/statistics-service/summary";
import { localDateKey } from "@/services/statistics-service/time-range";
import { createTransactionService } from "@/services/transaction-service";
import { createTestDatabase, insertUser } from "@/test/database";

type TxType = "expense" | "income" | "transfer" | "refund";
type Currency = "CNY" | "USD" | "EUR";

type RefTx = {
  id: string;
  type: TxType;
  amountMinor: number;
  currency: Currency;
  merchantName: string | null;
  description: string | null;
  categoryId: string | null;
  transactionTime: string;
  source: string;
  paymentMethod: string | null;
  platformTransactionId: string | null;
  currentRevisionId: string;
  revisionNumber: number;
  voidedAt: string | null;
};

const currencies: readonly Currency[] = ["CNY", "USD", "EUR"];
const txTypes: readonly TxType[] = ["expense", "income", "transfer", "refund"];
const merchants = ["Coffee Shop", "Starbucks", "Metro", "Landlord", "Grocery", null] as const;
const capturePlatforms = ["alipay", "wechat", "cmb", "taobao"] as const;
const parserByPlatform: Record<(typeof capturePlatforms)[number], string> = {
  alipay: "alipay_payment_page_v1",
  wechat: "wechat_payment_page_v1",
  cmb: "cmb_payment_page_v1",
  taobao: "taobao_payment_page_v1",
};
const boundaryTimes = [
  "2026-02-28T23:59:30.000Z",
  "2026-03-01T00:00:15.000Z",
  "2026-03-08T06:30:00.000Z",
  "2026-03-31T15:59:59.000Z",
  "2026-03-31T16:00:00.000Z",
  "2026-04-05T03:30:00.000Z",
  "2026-05-15T12:00:00.000Z",
  "2026-09-06T03:30:00.000Z",
  "2026-11-01T05:30:00.000Z",
] as const;

const disabledAiRuntime = (): AiCategorizationRuntime => ({
  provider: {
    name: "off",
    model: null,
    enabled: false,
    sendsDataToThirdParty: false,
    classifyBatch: async () => [],
  },
  autoThreshold: 0.85,
  batchSize: 20,
  configurationFingerprint: "off",
  metadata: {
    mode: "off",
    providerLabel: "Off",
    configured: false,
    enabled: false,
    sendsDataToThirdParty: false,
    model: null,
    disclosure: "",
    retentionPolicy: "",
  },
});

function makeRng(seed: number) {
  let state = seed >>> 0;
  return {
    next() {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state;
    },
    int(min: number, max: number) {
      return max <= min ? min : min + Math.floor((this.next() / 2 ** 32) * (max - min + 1));
    },
    bool(probability = 0.5) {
      return this.next() / 2 ** 32 < probability;
    },
    pick<T>(values: readonly T[]): T {
      return values[this.int(0, values.length - 1)]!;
    },
  };
}

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function refTotals(rows: RefTx[]) {
  const ofType = (type: TxType) => rows.filter((row) => row.type === type);
  const sum = (type: TxType) => ofType(type).reduce((acc, row) => acc + row.amountMinor, 0);
  const grossExpenseMinor = sum("expense");
  const refundMinor = sum("refund");
  const netExpenseMinor = grossExpenseMinor - refundMinor;
  const incomeMinor = sum("income");
  const transferMinor = sum("transfer");
  return {
    grossExpenseMinor,
    refundMinor,
    netExpenseMinor,
    incomeMinor,
    transferMinor,
    balanceMinor: incomeMinor - netExpenseMinor,
    expenseCount: ofType("expense").length,
    refundCount: ofType("refund").length,
    incomeCount: ofType("income").length,
    transferCount: ofType("transfer").length,
    transactionCount: rows.length,
  };
}

function csvEscape(value: string) {
  return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

describe("seeded stateful ledger model reconciliation", () => {
  const timeZones = [
    "Asia/Shanghai",
    "America/New_York",
    "America/Santiago",
    "Asia/Kathmandu",
    "Pacific/Kiritimati",
    "Australia/Lord_Howe",
  ] as const;

  it.each(timeZones)(
    "maintains ledger, pagination, statistics, and workflow invariants under seeded random operations in %s",
    async (initialTimeZone) => {
      const seed = 20270101 + timeZones.indexOf(initialTimeZone) * 97;
      const rng = makeRng(seed);
      const previousStorageRoot = process.env.FILE_STORAGE_ROOT;
      const tmpDir = mkdtempSync(path.join(os.tmpdir(), "zowl-model-test-"));
      process.env.FILE_STORAGE_ROOT = tmpDir;
      const { db, sqlite } = createTestDatabase();
      const userId = "model-user";
      const otherUserId = "other-user";

      try {
        insertUser(db, { id: userId, timezone: initialTimeZone });
        insertUser(db, { id: otherUserId, timezone: "UTC" });
        const seededAt = "2026-01-01T00:00:00.000Z";
        db.insert(categories).values(defaultCategoryRows(userId, "en", seededAt)).run();
        db.insert(categories).values(defaultCategoryRows(otherUserId, "en", seededAt)).run();

        const ledger = createLedgerTransactionService(db);
        const manual = createManualPostingAdapter(db);
        const amend = createTransactionAmendmentAdapter(db);
        const txReader = createTransactionService(db);
        const stats = createStatisticsService(db);
        const cats = createCategoryManagementService(db);
        const captures = createNotificationCaptureService(db, disabledAiRuntime);
        const imports = createImportService(db, createLocalFileStorage(db), disabledAiRuntime);
        const recurring = createRecurringExpenseService(db);

        let timeZone: string = initialTimeZone;
        let clockMs = Date.parse("2026-03-01T10:00:00.000Z");
        const refTxs = new Map<string, RefTx>();
        const manualHist: Array<{ input: Parameters<typeof manual.confirm>[1]; txId: string }> = [];
        const staleRevs: Array<{ txId: string; oldRevId: string }> = [];
        const seenCaptureKeys: string[] = [];

        const syncRefTx = (txId: string) => {
          const row = db
            .select()
            .from(transactions)
            .where(and(eq(transactions.id, txId), eq(transactions.userId, userId)))
            .get();
          expect(row).toBeTruthy();
          expect(row?.currentRevisionId).toBeTruthy();
          refTxs.set(txId, {
            id: row!.id,
            type: row!.type,
            amountMinor: row!.amountMinor,
            currency: row!.currency as Currency,
            merchantName: row!.merchantName,
            description: row!.description,
            categoryId: row!.categoryId,
            transactionTime: row!.transactionTime,
            source: row!.source,
            paymentMethod: row!.paymentMethod,
            platformTransactionId: row!.platformTransactionId,
            currentRevisionId: row!.currentRevisionId!,
            revisionNumber: row!.revisionNumber,
            voidedAt: row!.voidedAt,
          });
        };

        const activeRefTxs = () => [...refTxs.values()].filter((tx) => !tx.voidedAt);
        const randTime = () => {
          const base = Date.parse(rng.pick(boundaryTimes));
          return new Date(base + rng.int(-90, 90) * 1000).toISOString();
        };
        const randAmount = () => rng.pick([1, 250, 1234, 2500, 5000, 15000, 60000]);

        const pickCategory = (type: TxType) => {
          if (rng.bool(0.25)) return null;
          const compatible = cats
            .list(userId)
            .filter((category) => categoryKindSupportsTransaction(category.kind, type));
          return compatible.length ? rng.pick(compatible).id : null;
        };

        const verifyCoreInvariants = () => {
          expect(sqlite.pragma("foreign_key_check")).toEqual([]);
          expect(
            db.select().from(postingConfirmations).where(eq(postingConfirmations.status, "committing")).all(),
          ).toEqual([]);
          expect(
            db.select().from(importBatches).where(eq(importBatches.status, "committing")).all(),
          ).toEqual([]);
          expect(
            db.select().from(recognitionJobs).where(eq(recognitionJobs.status, "committing")).all(),
          ).toEqual([]);

          const dbRows = db.select().from(transactions).where(eq(transactions.userId, userId)).all();
          expect(dbRows).toHaveLength(refTxs.size);
          const catMap = new Map(
            db.select().from(categories).where(eq(categories.userId, userId)).all().map((row) => [row.id, row]),
          );

          for (const row of dbRows) {
            const ref = refTxs.get(row.id)!;
            expect(ref).toBeTruthy();
            expect(row.type).toBe(ref.type);
            expect(row.amountMinor).toBe(ref.amountMinor);
            expect(row.currency).toBe(ref.currency);
            expect(row.categoryId).toBe(ref.categoryId);
            expect(row.transactionTime).toBe(ref.transactionTime);
            expect(row.currentRevisionId).toBe(ref.currentRevisionId);
            expect(row.revisionNumber).toBe(ref.revisionNumber);
            expect(Boolean(row.voidedAt)).toBe(Boolean(ref.voidedAt));

            const rev = db
              .select()
              .from(transactionRevisions)
              .where(eq(transactionRevisions.id, row.currentRevisionId!))
              .get();
            expect(rev?.revisionNumber).toBe(row.revisionNumber);
            if (row.voidedAt) {
              expect(rev?.kind).toBe("voiding");
              expect(txReader.get(userId, row.id)).toBeNull();
            } else {
              expect(rev?.factsSnapshot.amountMinor).toBe(row.amountMinor);
              expect(rev?.factsSnapshot.currency).toBe(row.currency);
              if (row.categoryId) {
                const cat = catMap.get(row.categoryId);
                expect(cat).toBeTruthy();
                expect(categoryKindSupportsTransaction(cat!.kind, row.type)).toBe(true);
              }
            }
          }

          const active = activeRefTxs();
          for (const cat of cats.list(userId)) {
            expect(cat.transactionCount).toBe(active.filter((tx) => tx.categoryId === cat.id).length);
          }

          // No pending recurring occurrences on archived rules, and active rules keep expense-compatible categories.
          const activeRules = db
            .select()
            .from(recurringExpenses)
            .where(and(eq(recurringExpenses.userId, userId), isNull(recurringExpenses.archivedAt)))
            .all();
          for (const rule of activeRules) {
            if (rule.categoryId) {
              const cat = catMap.get(rule.categoryId);
              expect(cat).toBeTruthy();
              expect(categoryKindSupportsTransaction(cat!.kind, "expense")).toBe(true);
            }
          }
          const activeRuleIds = new Set(activeRules.map((rule) => rule.id));
          const pendingOccs = db
            .select()
            .from(recurringExpenseOccurrences)
            .where(and(eq(recurringExpenseOccurrences.userId, userId), eq(recurringExpenseOccurrences.status, "pending")))
            .all();
          for (const occ of pendingOccs) {
            expect(activeRuleIds.has(occ.recurringExpenseId)).toBe(true);
          }

          const reviewingCaptures = db
            .select()
            .from(notificationCaptures)
            .where(and(eq(notificationCaptures.userId, userId), eq(notificationCaptures.status, "reviewing")))
            .all();
          expect(captures.pendingCount(userId)).toBe(reviewingCaptures.length);
        };

        const verifyReportsAndPagination = () => {
          const active = activeRefTxs();
          const first = txReader.listPage(userId, { page: 1, limit: 3 });
          expect(first.pagination.total).toBe(active.length);
          const allPagedIds = [...first.items.map((item) => item.id)];
          for (let page = 2; page <= first.pagination.totalPages; page += 1) {
            allPagedIds.push(...txReader.listPage(userId, { page, limit: 3 }).items.map((item) => item.id));
          }
          expect(new Set(allPagedIds).size).toBe(allPagedIds.length);
          expect([...allPagedIds].sort()).toEqual(active.map((tx) => tx.id).sort());

          for (const currency of currencies) {
            const group = active.filter((tx) => tx.currency === currency);
            const total = first.totals.find((entry) => entry.currency === currency);
            if (!group.length) {
              expect(total).toBeUndefined();
            } else {
              const expected = refTotals(group);
              expect(total).toEqual({
                currency,
                expenseMinor: expected.grossExpenseMinor,
                refundMinor: expected.refundMinor,
                incomeMinor: expected.incomeMinor,
                transferMinor: expected.transferMinor,
              });
            }
          }

          const activeWithDay = active.map((tx) => ({ ...tx, day: localDateKey(tx.transactionTime, timeZone) }));
          const months = new Set<string>(["2026-03", "2026-04"]);
          for (const tx of activeWithDay) months.add(tx.day.slice(0, 7));

          for (const month of months) {
            const [year, monthNum] = month.split("-").map(Number);
            const dateFrom = `${month}-01`;
            const dateTo = `${month}-${String(new Date(Date.UTC(year!, monthNum!, 0)).getUTCDate()).padStart(2, "0")}`;
            const prevMonth = new Date(Date.UTC(year!, monthNum! - 2, 1)).toISOString().slice(0, 7);
            const inMonth = activeWithDay.filter((tx) => tx.day.startsWith(month));

            const monthPage = txReader.listPage(userId, { dateFrom, dateTo, page: 1, limit: 5 });
            const monthIds = [...monthPage.items.map((item) => item.id)];
            for (let page = 2; page <= monthPage.pagination.totalPages; page += 1) {
              monthIds.push(
                ...txReader.listPage(userId, { dateFrom, dateTo, page, limit: 5 }).items.map((item) => item.id),
              );
            }
            expect([...monthIds].sort()).toEqual(inMonth.map((tx) => tx.id).sort());

            for (const currency of currencies) {
              const expected = refTotals(inMonth.filter((tx) => tx.currency === currency));
              const expectedPrev = refTotals(
                activeWithDay.filter((tx) => tx.currency === currency && tx.day.startsWith(prevMonth)),
              );
              const overview = stats.overview({ userId, month, timeZone, currency });
              const dashboard = stats.dashboard({ userId, month, timeZone, currency });

              expect(overview.summary).toEqual(expected);
              expect(dashboard.summary).toEqual(expected);
              expect(overview.previousSummary).toEqual(expectedPrev);
              expect(overview.changes.netExpense).toEqual(
                calculateMonthChange(expected.netExpenseMinor, expectedPrev.netExpenseMinor),
              );
              expect(overview.changes.balance).toEqual(
                calculateMonthChange(expected.balanceMinor, expectedPrev.balanceMinor),
              );
              expect(overview.dailyTrend.reduce((acc, day) => acc + day.grossExpenseMinor, 0)).toBe(
                expected.grossExpenseMinor,
              );
              expect(overview.dailyTrend.reduce((acc, day) => acc + day.refundMinor, 0)).toBe(expected.refundMinor);
              expect(overview.dailyTrend.reduce((acc, day) => acc + day.incomeMinor, 0)).toBe(expected.incomeMinor);
              expect(overview.dailyTrend.reduce((acc, day) => acc + day.transferMinor, 0)).toBe(
                expected.transferMinor,
              );
              expect(overview.categoryDistribution.reduce((acc, item) => acc + item.amountMinor, 0)).toBe(
                expected.grossExpenseMinor,
              );
              expect(overview.sourceDistribution.reduce((acc, item) => acc + item.amountMinor, 0)).toBe(
                expected.grossExpenseMinor,
              );
            }
          }
        };

        for (let step = 0; step < 45; step += 1) {
          const roll = rng.int(0, 99);
          if (roll < 22) {
            // Manual post (expense, income, transfer, partial/cross-month/cross-currency refund) + idempotent retry
            const txType = rng.pick(txTypes);
            const currency = rng.pick(currencies);
            const input = {
              type: txType,
              amount: minorToDecimal(randAmount(), currency),
              currency,
              merchantName: rng.pick(merchants),
              description: rng.bool(0.5) ? `step-${step}` : null,
              categoryId: pickCategory(txType),
              transactionTime: randTime(),
              paymentMethod: null,
              confirmation: { id: `mp-${seed}-${step}`, version: 1 },
            };
            let result = manual.confirm(userId, input);
            if (result.status === "needs_review" && result.items[0]?.assessmentDigest) {
              const overrideInput = {
                ...input,
                confirmation: { id: `mp-${seed}-${step}-ovr`, version: 1 },
                duplicateOverride: { assessmentDigest: result.items[0].assessmentDigest },
              };
              result = manual.confirm(userId, overrideInput);
              if (result.status === "completed") {
                if (result.outcome.outcome === "posted") syncRefTx(result.transaction.id);
                manualHist.push({ input: overrideInput, txId: result.transaction.id });
              }
            } else if (result.status === "completed") {
              if (result.outcome.outcome === "posted") syncRefTx(result.transaction.id);
              manualHist.push({ input, txId: result.transaction.id });
            }
          } else if (roll < 28 && manualHist.length) {
            // Retry identical confirmation id vs conflicting payload
            const prev = rng.pick(manualHist);
            const target = refTxs.get(prev.txId);
            if (target && !target.voidedAt) {
              const retried = manual.confirm(userId, prev.input);
              expect(retried.status === "completed" && retried.transaction.id === prev.txId).toBe(true);
            }
            expect(() =>
              manual.confirm(userId, { ...prev.input, description: "CONFLICT-DIFFERENT" }),
            ).toThrowError(expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT" }));
          } else if (roll < 42 && activeRefTxs().length) {
            // Amend transaction (type, amount, currency, category, time) + optional rule learning
            const target = rng.pick(activeRefTxs());
            const nextType = rng.pick(txTypes);
            const nextCurrency = rng.pick(currencies);
            const nextMerchant = rng.pick(merchants);
            const nextCategory = pickCategory(nextType);
            const learnRule =
              rng.bool(0.3) && Boolean(nextCategory) && Boolean(normalizeMerchantName(nextMerchant));
            const input = {
              type: nextType,
              amount: minorToDecimal(randAmount(), nextCurrency),
              currency: nextCurrency,
              merchantName: nextMerchant,
              description: `amended-${step}`,
              categoryId: nextCategory,
              transactionTime: randTime(),
              paymentMethod: target.paymentMethod,
              learnCategoryRule: learnRule,
              expectedRevisionId: target.currentRevisionId,
              operationId: `am-${seed}-${step}`,
            };
            try {
              let result = amend.amend(userId, target.id, input);
              if (result.status === "needs_review") {
                result = amend.amend(userId, target.id, {
                  ...input,
                  operationId: `am-${seed}-${step}-ovr`,
                  duplicateOverride: { assessmentDigest: result.assessmentDigest },
                });
              }
              if (result.status === "completed") {
                staleRevs.push({ txId: target.id, oldRevId: target.currentRevisionId });
                syncRefTx(target.id);
              }
            } catch (error: unknown) {
              expect((error as { code?: string })?.code).toBe("DUPLICATE_TRANSACTION");
            }
          } else if (roll < 48 && staleRevs.length) {
            // Stale client submission must fail with revision_conflict without mutating
            const stale = rng.pick(staleRevs);
            const cur = refTxs.get(stale.txId);
            if (cur && !cur.voidedAt && cur.currentRevisionId !== stale.oldRevId) {
              const conflict = amend.amend(userId, cur.id, {
                type: cur.type,
                amount: minorToDecimal(cur.amountMinor + 100, cur.currency),
                currency: cur.currency,
                merchantName: cur.merchantName,
                description: "stale",
                categoryId: cur.categoryId,
                transactionTime: cur.transactionTime,
                paymentMethod: cur.paymentMethod,
                learnCategoryRule: false,
                expectedRevisionId: stale.oldRevId,
                operationId: `stale-am-${seed}-${step}`,
              });
              expect(conflict.status).toBe("revision_conflict");
            }
          } else if (roll < 56 && activeRefTxs().length >= 2) {
            // Atomic bulk void (valid or with one corrupted stale revision) + idempotent retry
            const active = activeRefTxs();
            const picked = [active[0]!, active[1]!];
            const corrupt = rng.bool(0.5);
            const targets = picked.map((tx, idx) => ({
              transactionId: tx.id,
              expectedRevisionId: corrupt && idx === 1 ? "stale-rev-id" : tx.currentRevisionId,
            }));
            const opId = `bv-${seed}-${step}`;
            const outcome = ledger.voidTransaction(userId, { operationId: opId, targets });
            if (corrupt) {
              expect(outcome.status).toBe("revision_conflict");
            } else {
              expect(outcome.status).toBe("completed");
              for (const tx of picked) {
                staleRevs.push({ txId: tx.id, oldRevId: tx.currentRevisionId });
                syncRefTx(tx.id);
              }
              const retried = ledger.voidTransaction(userId, { operationId: opId, targets });
              expect(retried.status).toBe("completed");
            }
          } else if (roll < 64) {
            // Category create / update kind / delete / built-in name switch
            const custom = cats.list(userId).filter((cat) => !cat.isSystem);
            if (!custom.length || rng.bool(0.45)) {
              try {
                cats.create(userId, {
                  name: `Custom-${rng.int(1, 6)}`,
                  kind: rng.pick(["expense", "income", "both"]),
                  icon: "Tag",
                  color: "#2563eb",
                });
              } catch (error: unknown) {
                expect((error as { code?: string })?.code).toBe("CATEGORY_NAME_CONFLICT");
              }
            } else if (rng.bool(0.5)) {
              const target = rng.pick(custom);
              try {
                cats.update(userId, target.id, { kind: rng.pick(["expense", "income", "both"]) });
              } catch (error: unknown) {
                expect((error as { code?: string })?.code).toBe("CATEGORY_KIND_IN_USE");
              }
            } else {
              const target = rng.pick(custom);
              try {
                cats.remove(userId, target.id);
                for (const [id, ref] of refTxs) {
                  if (ref.categoryId === target.id) syncRefTx(id);
                }
              } catch (error: unknown) {
                expect((error as { code?: string })?.code).toBe("CATEGORY_IN_USE");
              }
            }
          } else if (roll < 78) {
            // Notification captures: ingest (with duplicate key / out-of-order), confirm/skip, stale version
            if (rng.bool(0.55)) {
              captures.updateSettings(userId, {
                autoPostPaymentPages: rng.bool(0.4),
                autoPostMaxAmountMinor: rng.pick([0, 3000, 10000]),
                autoPostTrustedMaxAmountMinor: 50000,
              });
              const platform = rng.pick(capturePlatforms);
              const key =
                rng.bool(0.3) && seenCaptureKeys.length
                  ? rng.pick(seenCaptureKeys)
                  : sha256(`cap-${seed}-${step}`);
              const ingested = await captures.ingest(
                userId,
                {
                  events: [
                    {
                      idempotencyKey: key,
                      platform,
                      sourcePackage: packageForPlatform[platform],
                      postedAt: randTime(),
                      parserId: parserByPlatform[platform],
                      parserVersion: 1,
                      evidenceDigest: sha256(`ev-${seed}-${step}`),
                      confidenceBasisPoints: 9500,
                      facts: { amountMinor: randAmount(), merchantName: rng.pick(merchants) },
                    },
                  ],
                },
                "en",
              );
              const item = ingested.items[0]!;
              if (item.status === "accepted") {
                seenCaptureKeys.push(item.idempotencyKey);
                const cap = captures.get(userId, item.captureId);
                if (cap.resultTransactionId) syncRefTx(cap.resultTransactionId);
              }
            } else {
              const reviewing = captures.list(userId, { status: "reviewing", page: 1, limit: 20 }).items;
              if (reviewing.length) {
                const cap = rng.pick(reviewing);
                expect(() =>
                  captures.confirm(userId, cap.id, { decision: "post", version: cap.confirmationVersion + 9 }),
                ).toThrowError(expect.objectContaining({ code: "CAPTURE_CHANGED" }));
                const decision = rng.pick(["post", "skip"] as const);
                let result = captures.confirm(userId, cap.id, {
                  decision,
                  version: cap.confirmationVersion,
                  ...(decision === "post" && cap.duplicateStatus === "possible_duplicate" && cap.duplicateAssessmentDigest
                    ? { assessmentDigest: cap.duplicateAssessmentDigest }
                    : {}),
                  ...(decision === "post" && cap.duplicateStatus === "duplicate" && cap.duplicateTransactionId
                    ? { linkTransactionId: cap.duplicateTransactionId }
                    : {}),
                });
                if (result.status === "needs_review" && result.review?.assessmentDigest) {
                  result = captures.confirm(userId, cap.id, {
                    decision: "post",
                    version: result.capture.confirmationVersion,
                    assessmentDigest: result.review.assessmentDigest,
                  });
                }
                if (result.status === "completed" && result.outcome.outcome === "posted" && result.outcome.transactionId) {
                  syncRefTx(result.outcome.transactionId);
                }
              }
            }
          } else if (roll < 86) {
            // Generic CSV import + roundtrip re-import dedup check + idempotent confirm
            const existingOther = activeRefTxs().filter((tx) => tx.source === "other" && tx.amountMinor > 0);
            const lines = ["date,type,amount,currency,merchant,description,id"];
            lines.push(
              `2026-04-10T12:00:00Z,expense,24.50,CNY,CsvShop-${step},Lunch,CSV-${seed}-${step}`,
            );
            lines.push(
              `2026-05-02T12:00:00Z,refund,−10.00,CNY,CsvShop-${step},Partial refund,CSV-${seed}-${step}-R`,
            );
            for (const tx of existingOther.slice(0, 2)) {
              lines.push(
                [
                  tx.transactionTime,
                  tx.type,
                  minorToDecimal(tx.amountMinor, tx.currency),
                  tx.currency,
                  csvEscape(tx.merchantName ?? ""),
                  csvEscape(tx.description ?? ""),
                  csvEscape(tx.platformTransactionId ?? ""),
                ].join(","),
              );
            }
            const uploaded = await imports.upload(
              userId,
              new File([lines.join("\n")], `batch-${step}.csv`, { type: "text/csv" }),
            );
            const review = imports.getReview(userId, uploaded.batchId, { page: 1, pageSize: 50 });
            // Exported/re-imported existing rows must be detected as duplicate or possible_duplicate
            for (const item of review.items.slice(2)) {
              expect(["duplicate", "possible_duplicate"]).toContain(item.duplicateStatus);
            }
            for (const item of review.items) {
              if (item.decision === "pending") {
                imports.setItemDecision(userId, uploaded.batchId, item.id, "skip");
              }
            }
            const confirmed = imports.confirm(userId, uploaded.batchId);
            for (const item of confirmed.items) {
              if (item.resultTransactionId) syncRefTx(item.resultTransactionId);
            }
            // Retry confirm must be idempotent
            const countBeforeRetry = db.select().from(transactions).where(eq(transactions.userId, userId)).all().length;
            imports.confirm(userId, uploaded.batchId);
            expect(db.select().from(transactions).where(eq(transactions.userId, userId)).all()).toHaveLength(
              countBeforeRetry,
            );
          } else if (roll < 96) {
            // Recurring expense lifecycle: create, advance clock + sync, resolve (post/skip/reopen), archive
            const listed = recurring.list(userId, new Date(clockMs), timeZone);
            if (!listed.rules.length || rng.bool(0.3)) {
              const cadence = rng.pick(["monthly", "yearly"] as const);
              recurring.create(
                userId,
                {
                  name: `Fixed-${step}`,
                  merchantName: rng.pick(["Landlord", "Metro", null]),
                  amountMinor: rng.bool(0.75) ? 2500 : null,
                  categoryId: pickCategory("expense"),
                  cadence,
                  dayOfMonth: rng.pick([1, 28, 29, 30, 31]),
                  monthOfYear: cadence === "yearly" ? rng.pick([2, 12]) : null,
                },
                new Date(clockMs),
                timeZone,
              );
            } else if (rng.bool(0.45)) {
              clockMs += rng.int(5, 32) * 86_400_000;
              recurring.sync(userId, new Date(clockMs), timeZone);
            } else if (listed.pending.length) {
              const occ = rng.pick(listed.pending);
              const today = calendarDate(new Date(clockMs), timeZone);
              const postDate = occ.dueDate <= today ? occ.dueDate : today;
              if (rng.bool(0.5)) {
                const payload = {
                  action: "post" as const,
                  version: occ.version,
                  ...(occ.amountMinor === null ? { amount: "25.00" } : {}),
                  date: postDate,
                  acknowledgedTransactionIds: occ.matches.map((match) => match.id),
                };
                try {
                  const posted = recurring.resolve(userId, occ.id, payload, new Date(clockMs), timeZone);
                  expect(posted.status).toBe("posted");
                  syncRefTx(posted.resultTransactionId!);
                  // Idempotent retry with old version
                  const retried = recurring.resolve(userId, occ.id, payload, new Date(clockMs), timeZone);
                  expect(retried.resultTransactionId).toBe(posted.resultTransactionId);
                } catch (error: unknown) {
                  expect(["EXPENSE_CHANGED", "LEDGER_CONFLICT"]).toContain((error as { code?: string })?.code);
                }
              } else {
                const skipped = recurring.resolve(
                  userId,
                  occ.id,
                  { action: "skip", version: occ.version },
                  new Date(clockMs),
                  timeZone,
                );
                expect(skipped.status).toBe("skipped");
                const reopened = recurring.resolve(
                  userId,
                  occ.id,
                  { action: "reopen", version: skipped.version },
                  new Date(clockMs),
                  timeZone,
                );
                expect(reopened.status).toBe("pending");
              }
            } else {
              const rule = rng.pick(listed.rules);
              recurring.archive(userId, rule.id, { version: rule.version }, new Date(clockMs));
            }
          } else {
            // Switch timezone & add other-user tenant noise
            timeZone = rng.pick(timeZones);
            db.update(users).set({ timezone: timeZone }).where(eq(users.id, userId)).run();
            manual.confirm(otherUserId, {
              type: "expense",
              amount: "99.99",
              currency: "CNY",
              merchantName: "OtherTenant",
              description: "isolation",
              categoryId: null,
              transactionTime: randTime(),
              paymentMethod: null,
              confirmation: { id: `other-${seed}-${step}-${randomUUID()}`, version: 1 },
            });
          }

          verifyCoreInvariants();
          if (step % 15 === 0 || step === 44) verifyReportsAndPagination();
        }
      } finally {
        sqlite.close();
        rmSync(tmpDir, { recursive: true, force: true });
        if (previousStorageRoot === undefined) {
          delete process.env.FILE_STORAGE_ROOT;
        } else {
          process.env.FILE_STORAGE_ROOT = previousStorageRoot;
        }
      }
    },
  );
});
