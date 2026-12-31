import { expect, it } from "vitest";

import { transactions, transactionSources, transactionTypes } from "@/db/schema";
import { createStatisticsService } from "@/services/statistics-service";
import { createTransactionService } from "@/services/transaction-service";
import { createTestDatabase, insertCategory, insertUser } from "@/test/database";

const currencies = ["CNY", "USD", "EUR"];
const months = ["2024-02", "2025-02", "2026-03", "2026-09", "2026-11", "2027-01"];
const zones = ["Asia/Shanghai", "America/New_York", "America/Santiago", "Asia/Kathmandu", "Pacific/Kiritimati", "Pacific/Pago_Pago"];

type Entry = { type: string; amountMinor: number };

function totals(rows: Entry[]) {
  const ofType = (type: string) => rows.filter((row) => row.type === type);
  const sum = (type: string) => ofType(type).reduce((n, row) => n + row.amountMinor, 0);
  const netExpenseMinor = sum("expense") - sum("refund");
  return {
    grossExpenseMinor: sum("expense"), refundMinor: sum("refund"), netExpenseMinor,
    incomeMinor: sum("income"), transferMinor: sum("transfer"), balanceMinor: sum("income") - netExpenseMinor,
    expenseCount: ofType("expense").length, refundCount: ofType("refund").length,
    incomeCount: ofType("income").length, transferCount: ofType("transfer").length,
    transactionCount: rows.length,
  };
}

it.each(zones)("reconciles the dashboard, overview and paged ledger in %s", (timeZone) => {
  const { db, sqlite } = createTestDatabase();
  const userId = "reader";
  const statistics = createStatisticsService(db);
  const ledger = createTransactionService(db);
  const calendar = new Intl.DateTimeFormat("sv-SE", { timeZone });
  let seed = 12345 + zones.indexOf(timeZone);
  function random(limit: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * limit);
  }
  try {
    insertUser(db, { id: userId, timezone: timeZone });
    insertUser(db, { id: "other" });
    insertCategory(db, { id: "food", userId, name: "Food", kind: "expense" });
    const rows = months.flatMap((month) =>
      Array.from({ length: 120 }, (_, index) => {
        const id = month + "-" + index;
        const time = Date.parse(month + "-01T00:00:00Z") + (random(36 * 24) - 48) * 3600000;
        const transactionTime = new Date(time).toISOString();
        const type = transactionTypes[random(transactionTypes.length)];
        const owner = random(10) ? userId : "other";
        const row = {
          id, userId: owner, type, amountMinor: random(100000), currency: currencies[random(currencies.length)],
          categoryId: owner === userId && type === "expense" && random(2) ? "food" : null,
          source: transactionSources[random(transactionSources.length)], transactionTime, fingerprint: id,
          createdAt: transactionTime, updatedAt: transactionTime, voidedAt: random(8) ? null : transactionTime,
        };
        db.insert(transactions).values(row).run();
        return { ...row, day: calendar.format(time) };
      }),
    ).filter((row) => row.userId === userId && !row.voidedAt);

    for (const month of months) {
      const dateFrom = month + "-01";
      const [year, monthNumber] = month.split("-").map(Number);
      const dateTo = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
      const previousMonth = new Date(Date.UTC(year, monthNumber - 2, 1)).toISOString().slice(0, 7);
      const current = rows.filter((row) => row.day.startsWith(month));
      const query = { dateFrom, dateTo, page: 1, limit: 7 };
      const first = ledger.listPage(userId, query);
      const ids = first.items.map((row) => row.id);
      for (let page = 2; page <= first.pagination.totalPages; page++) {
        ids.push(...ledger.listPage(userId, { ...query, page }).items.map((row) => row.id));
      }
      expect(ids.sort()).toEqual(current.map((row) => row.id).sort());
      for (const currency of currencies) {
        const input = { userId, month, timeZone, currency };
        const selected = rows.filter((row) => row.currency === currency);
        const expected = totals(current.filter((row) => row.currency === currency));
        const overview = statistics.overview(input);
        const dashboard = statistics.dashboard(input);
        const previous = totals(selected.filter((row) => row.day.startsWith(previousMonth)));
        for (const report of [overview, dashboard]) {
          expect(report.summary).toEqual(expected);
          expect(report.previousSummary).toEqual(previous);
          expect(report.changes.balance.deltaMinor).toBe(expected.balanceMinor - previous.balanceMinor);
          expect(report.changes.netExpense.deltaMinor).toBe(expected.netExpenseMinor - previous.netExpenseMinor);
          for (const item of report.currencyBreakdown) {
            expect(item.summary).toEqual(totals(current.filter((row) => row.currency === item.currency)));
          }
        }
        expect(first.totals.find((row) => row.currency === currency)).toEqual({
          currency, expenseMinor: expected.grossExpenseMinor, refundMinor: expected.refundMinor,
          incomeMinor: expected.incomeMinor, transferMinor: expected.transferMinor,
        });
        for (const day of overview.dailyTrend) {
          expect(day).toMatchObject(totals(selected.filter((row) => row.day === day.date)));
        }
        for (const point of overview.monthlyTrend) {
          expect(point).toMatchObject(totals(selected.filter((row) => row.day.startsWith(point.month))));
        }
        for (const distribution of [overview.categoryDistribution, overview.sourceDistribution]) {
          for (const item of distribution) {
            const group = current.filter((row) =>
              row.currency === currency && row.type === "expense" &&
              ("source" in item ? row.source === item.source : row.categoryId === item.categoryId),
            );
            const amount = group.reduce((sum, row) => sum + row.amountMinor, 0);
            expect(item.transactionCount).toBe(group.length);
            expect(item.amountMinor).toBe(amount);
            const basisPoints = Math.floor((amount * 20000 + expected.grossExpenseMinor) / (2 * expected.grossExpenseMinor));
            expect(item.sharePercent).toBe(expected.grossExpenseMinor ? basisPoints / 100 : 0);
          }
          expect(distribution.reduce((n, row) => n + row.amountMinor, 0)).toBe(expected.grossExpenseMinor);
          expect(distribution.reduce((n, row) => n + row.transactionCount, 0)).toBe(expected.expenseCount);
        }
      }
    }
  } finally {
    sqlite.close();
  }
});
