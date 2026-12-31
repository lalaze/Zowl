import { randomUUID } from "node:crypto";
import { and, desc, eq, getTableColumns, gte, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";

import { db, type Database } from "@/db/client";
import { recurringExpenses as rules, recurringExpenseOccurrences as occurrences, transactionRevisions, transactions } from "@/db/schema";
import { normalizeMerchantName } from "@/lib/merchant";
import { ServiceError } from "@/services/error";
import { createLedgerTransactionService } from "@/services/ledger-transaction";
import { assertLedgerCategory } from "@/services/ledger-transaction/validation";
import { calendarDate, firstDue, localTime, shiftDay } from "./calendar";
import { actionSchema, changeSchema, ruleSchema, versionSchema } from "./schema";

type Rule = typeof rules.$inferSelect;
type Occurrence = typeof occurrences.$inferSelect;

export class RecurringExpenseError extends ServiceError {
  constructor(code: string, message: string, status: number, readonly occurrence?: unknown) {
    super(code, message, status);
  }
}

function changed(occurrence?: unknown): never {
  throw new RecurringExpenseError("EXPENSE_CHANGED", "Review the updated expense and try again", 409, occurrence);
}

function active(userId: string) {
  return and(eq(rules.userId, userId), isNull(rules.archivedAt));
}

function getRule(source: Database, userId: string, id: string) {
  const rule = source.select().from(rules).where(and(active(userId), eq(rules.id, id))).get();
  if (!rule) throw new RecurringExpenseError("NOT_FOUND", "Fixed expense not found", 404);
  return rule;
}

function matches(source: Database, rule: Rule, dueDate: string, timezone: string, enteredAmountMinor: number | null = null) {
  const payee = normalizeMerchantName(rule.merchantName);
  const wanted = or(
    rule.amountMinor !== null ? eq(transactions.amountMinor, rule.amountMinor)
      : payee ? sql`normalize_merchant(${transactions.merchantName}) = ${payee}` : undefined,
    enteredAmountMinor !== null ? eq(transactions.amountMinor, enteredAmountMinor) : undefined,
  );
  if (!wanted) return [];
  return source.select({
    id: transactions.id, merchantName: transactions.merchantName, amountMinor: transactions.amountMinor,
    transactionTime: transactions.transactionTime, description: transactions.description,
  }).from(transactions)
    .leftJoin(occurrences, eq(occurrences.resultTransactionId, transactions.id))
    .where(and(
      eq(transactions.userId, rule.userId), isNull(transactions.voidedAt), isNull(occurrences.id),
      eq(transactions.currency, "CNY"), eq(transactions.type, "expense"),
      gte(transactions.transactionTime, localTime(shiftDay(dueDate, -3), timezone)),
      lt(transactions.transactionTime, localTime(shiftDay(dueDate, 4), timezone)),
      wanted,
    )).orderBy(transactions.transactionTime, transactions.id).all();
}

function project(source: Database, rule: Rule, occurrence: Occurrence, timezone: string) {
  const { name, amountMinor, merchantName, categoryId } = rule;
  return { ...occurrence, name, amountMinor, merchantName, categoryId,
    matches: matches(source, rule, occurrence.dueDate, timezone, occurrence.enteredAmountMinor) };
}

function pending(userId: string) {
  return and(eq(occurrences.userId, userId), eq(occurrences.status, "pending"));
}

function settle(source: Database, row: Occurrence, status: Occurrence["status"], resultTransactionId: string | null, updatedAt: string) {
  return source.update(occurrences).set({
    status, resultTransactionId, updatedAt, version: row.version + 1,
    autoLinkAllowed: status === "pending" ? false : row.autoLinkAllowed,
  }).where(eq(occurrences.id, row.id)).returning().get();
}

export function createRecurringExpenseService(database: Database = db) {
  function create(userId: string, raw: unknown, now: Date, timezone: string) {
    const input = ruleSchema.parse(raw);
    assertLedgerCategory(database, userId, input.categoryId, "expense");
    return database.insert(rules).values({
      ...input, id: randomUUID(), userId, nextDueDate: firstDue(input, calendarDate(now, timezone)),
      createdAt: now.toISOString(), updatedAt: now.toISOString(),
    }).returning().get();
  }

  function update(userId: string, id: string, raw: unknown, now: Date, timezone: string) {
    const { version, paused, ...patch } = changeSchema.parse(raw);
    // A page left open can edit a rule before anything has read the date that just came due.
    sync(userId, now, timezone);
    return database.transaction((tx) => {
      const rule = getRule(tx, userId, id);
      if (rule.version !== version) changed();
      const input = ruleSchema.parse({ ...rule, ...patch });
      if (input.categoryId !== rule.categoryId) assertLedgerCategory(tx, userId, input.categoryId, "expense");
      let nextDueDate = rule.nextDueDate;
      if ((paused === false && rule.pausedAt) || input.dayOfMonth !== rule.dayOfMonth ||
          input.monthOfYear !== rule.monthOfYear) {
        nextDueDate = firstDue(input, calendarDate(now, timezone));
        while (tx.select().from(occurrences).where(and(
          eq(occurrences.recurringExpenseId, id), eq(occurrences.dueDate, nextDueDate),
        )).get()) nextDueDate = firstDue(input, shiftDay(nextDueDate, 1));
      }
      const updatedAt = now.toISOString();
      if (Object.keys(patch).length) {
        // Linked and skipped dates can return to review after the edit.
        tx.update(occurrences).set({ enteredAmountMinor: null })
          .where(and(eq(occurrences.recurringExpenseId, id), ne(occurrences.status, "posted"),
            isNotNull(occurrences.enteredAmountMinor))).run();
        tx.update(occurrences).set({ version: sql`${occurrences.version} + 1`, updatedAt })
          .where(and(pending(userId), eq(occurrences.recurringExpenseId, id))).run();
      }
      return tx.update(rules).set({
        ...input, nextDueDate, updatedAt, version: version + 1,
        pausedAt: paused === undefined ? rule.pausedAt : paused ? rule.pausedAt ?? updatedAt : null,
      }).where(eq(rules.id, id)).returning().get();
    }, { behavior: "immediate" });
  }

  function archive(userId: string, id: string, raw: unknown, now: Date) {
    const { version } = versionSchema.parse(raw);
    return database.transaction((tx) => {
      const rule = getRule(tx, userId, id);
      if (rule.version !== version) changed();
      tx.delete(occurrences).where(and(pending(userId), eq(occurrences.recurringExpenseId, id))).run();
      return tx.update(rules).set({
        archivedAt: now.toISOString(), updatedAt: now.toISOString(), version: version + 1,
      }).where(eq(rules.id, id)).returning().get();
    }, { behavior: "immediate" });
  }

  function sync(userId: string, now: Date, timezone: string) {
    const today = calendarDate(now, timezone);
    const stamp = now.toISOString();
    return database.transaction((tx) => {
      const due = tx.select().from(rules).where(and(
        active(userId), isNull(rules.pausedAt), lte(rules.nextDueDate, today),
      )).all();
      for (const rule of due) {
        let date = rule.nextDueDate;
        while (date <= today) {
          tx.insert(occurrences).values({
            id: randomUUID(), userId, recurringExpenseId: rule.id, dueDate: date,
            createdAt: stamp, updatedAt: stamp,
          }).onConflictDoNothing({ target: [occurrences.recurringExpenseId, occurrences.dueDate] }).run();
          date = firstDue(rule, shiftDay(date, 1));
        }
        tx.update(rules).set({ nextDueDate: date, updatedAt: stamp }).where(eq(rules.id, rule.id)).run();
      }
      const rows = tx.select({ row: occurrences, rule: rules }).from(occurrences)
        .innerJoin(rules, eq(occurrences.recurringExpenseId, rules.id))
        .where(and(pending(userId), active(userId))).orderBy(occurrences.dueDate, occurrences.id).all();
      let count = rows.length;
      for (const { row, rule } of rows) {
        const payee = normalizeMerchantName(rule.merchantName);
        if (!row.autoLinkAllowed || !payee || !rule.amountMinor) continue;
        const found = matches(tx, rule, row.dueDate, timezone);
        if (found.length === 1 && normalizeMerchantName(found[0].merchantName) === payee) {
          settle(tx, row, "auto_linked", found[0].id, stamp);
          count--;
        }
      }
      return count;
    }, { behavior: "immediate" });
  }

  function list(userId: string, now: Date, timezone: string) {
    sync(userId, now, timezone);
    const visible = database.select().from(rules).where(active(userId)).orderBy(rules.nextDueDate).all();
    const byId = new Map(visible.map((rule) => [rule.id, rule]));
    const entries = database.select().from(occurrences).where(pending(userId)).orderBy(occurrences.dueDate).all()
      .map((row) => project(database, byId.get(row.recurringExpenseId)!, row, timezone));
    return {
      rules: visible.map((rule) => ({
        ...rule,
        settled: database.select({
          ...getTableColumns(occurrences),
          transactionVoided: sql<boolean>`${transactions.voidedAt} is not null`.mapWith(Boolean),
        }).from(occurrences)
          .leftJoin(transactions, eq(transactions.id, occurrences.resultTransactionId))
          .where(and(eq(occurrences.recurringExpenseId, rule.id), ne(occurrences.status, "pending")))
          .orderBy(desc(occurrences.dueDate)).limit(12).all(),
      })),
      pending: entries, pendingCount: entries.length,
    };
  }

  function resolve(userId: string, id: string, raw: unknown, now: Date, timezone: string) {
    const input = actionSchema.parse(raw);
    const outcome = database.transaction((tx) => {
      const row = tx.select().from(occurrences).where(and(eq(occurrences.id, id), eq(occurrences.userId, userId))).get();
      if (!row) throw new RecurringExpenseError("NOT_FOUND", "Fixed expense occurrence is unavailable", 404);
      const rule = getRule(tx, userId, row.recurringExpenseId);
      const stamp = now.toISOString();
      if (row.version !== input.version) {
        if (row.version === input.version + 1 && input.action === "post" && row.status === "posted" && row.resultTransactionId) {
          const original = tx.select({ facts: transactionRevisions.factsSnapshot }).from(transactionRevisions)
            .where(and(eq(transactionRevisions.transactionId, row.resultTransactionId),
              eq(transactionRevisions.kind, "posting"))).get()?.facts;
          if (original && original.amountMinor === (input.amount ?? rule.amountMinor) &&
              original.categoryId === (input.categoryId === undefined ? rule.categoryId : input.categoryId) &&
              calendarDate(new Date(original.transactionTime), timezone) === input.date) return row;
        }
        if (row.version === input.version + 1 && (
          (input.action === "skip" && row.status === "skipped") ||
          (input.action === "link" && row.status === "linked" && row.resultTransactionId === input.transactionId)
        )) return row;
        changed(row.status === "pending" ? project(tx, rule, row, timezone) : row);
      }
      if (input.action === "reopen") {
        if (row.status === "posted" || row.status === "pending") changed(row);
        return settle(tx, row, "pending", null, stamp);
      }
      if (row.status !== "pending") changed(row);
      if (input.action === "skip") return settle(tx, row, "skipped", null, stamp);
      const enteredAmountMinor = input.action === "post" ? input.amount ?? null : row.enteredAmountMinor;
      const current = project(tx, rule, { ...row, enteredAmountMinor }, timezone);
      if (input.action === "link") {
        if (!current.matches.some((match) => match.id === input.transactionId)) changed(current);
        return settle(tx, row, "linked", input.transactionId, stamp);
      }
      if (current.matches.some((match) => !input.acknowledgedTransactionIds.includes(match.id))) {
        // Committed before the refusal, so the list a client reloads offers the same payments.
        tx.update(occurrences).set({ enteredAmountMinor }).where(eq(occurrences.id, id)).run();
        return { unseen: current };
      }
      const amountMinor = input.amount ?? rule.amountMinor;
      if (!amountMinor) throw new RecurringExpenseError("AMOUNT_REQUIRED", "Enter an amount for this expense", 422);
      if (input.date > calendarDate(now, timezone)) {
        throw new RecurringExpenseError("FUTURE_DATE", "Choose today or an earlier date", 422);
      }
      const categoryId = input.categoryId === undefined ? rule.categoryId : input.categoryId;
      assertLedgerCategory(tx, userId, categoryId, "expense");
      const noon = localTime(input.date, timezone, 12);
      const ledger = createLedgerTransactionService(tx);
      const confirm = (duplicateOverride?: { assessmentDigest: string }) => ledger.confirmPosting(userId, {
        identity: { id: `recurring:${id}`, version: row.version },
        items: [{
          sourceItemRef: id, decision: "post", duplicateOverride,
          candidate: {
            provenance: { kind: "recurring_expense", occurrenceId: id, recurringExpenseId: rule.id },
            facts: {
              type: "expense", currency: "CNY", amountMinor, categoryId,
              merchantName: rule.merchantName ?? rule.name, description: rule.name,
              transactionTime: noon > stamp ? stamp : noon, paymentMethod: null,
            },
          },
        }],
      });
      let result = confirm();
      const review = result.status === "needs_review" ? result.items[0] : null;
      if (review?.assessment?.status === "possible_duplicate" && review.assessmentDigest &&
          review.assessment.matchedTransactionId &&
          input.acknowledgedTransactionIds.includes(review.assessment.matchedTransactionId)) {
        result = confirm({ assessmentDigest: review.assessmentDigest });
      }
      if (result.status !== "completed" || result.items[0]?.outcome !== "posted") {
        throw new RecurringExpenseError("LEDGER_CONFLICT", "A payment may already be recorded. Check the ledger", 409, current);
      }
      return settle(tx, row, "posted", result.items[0].transactionId, stamp);
    }, { behavior: "immediate" });
    if ("unseen" in outcome) changed(outcome.unseen);
    return outcome;
  }

  return { create, update, archive, list, sync, resolve };
}

export const recurringExpenseService = createRecurringExpenseService();
export type RecurringList = ReturnType<typeof recurringExpenseService.list>;
