import { createLedgerTransactionService } from "@/services/ledger-transaction";
import { afterEach, beforeEach, expect, it } from "vitest";
import { categories, recurringExpenseOccurrences, transactions, transactionRevisions } from "@/db/schema";
import { createDeduplicationService } from "@/services/deduplication-service";
import { createTestDatabase, insertCategory, insertUser, type TestDatabase } from "@/test/database";
import { createRecurringExpenseService } from "./index";

const zone = "Asia/Shanghai";
const now = new Date("2027-01-31T06:00Z");
const stamp = now.toISOString();
const rule = { name: "Studio", dayOfMonth: 31, monthOfYear: null, cadence: "monthly",
  amountMinor: 1870, merchantName: "Acme", categoryId: null };
const post = { action: "post", version: 1, date: "2027-01-31" };
let database: TestDatabase;
let service: ReturnType<typeof createRecurringExpenseService>;
const list = (date = now) => service.list("a", date, zone);
const resolve = (id: string, input: unknown) => service.resolve("a", id, input, now, zone);

beforeEach(() => {
  database = createTestDatabase();
  service = createRecurringExpenseService(database.db);
  for (const id of ["a", "b"]) {
    insertUser(database.db, { id, timezone: zone });
    insertCategory(database.db, { id, userId: id, name: "Other", kind: "expense" });
  }
});
afterEach(() => database.sqlite.close());

function payment(id: string, patch: Partial<typeof transactions.$inferInsert> = {}) {
  database.db.insert(transactions).values({
    id, userId: "a", type: "expense", amountMinor: 1870, merchantName: " ACME!",
    transactionTime: "2027-01-27T16:00:00.000Z", source: "manual", fingerprint: id,
    createdAt: stamp, updatedAt: stamp, ...patch,
  }).run();
}

it("catches up only since creation, once, and preserves the 31st", () => {
  service.create("a", rule, now, zone);
  const april = new Date("2027-04-30T06:00Z");
  expect(service.sync("a", april, zone)).toBe(4);
  const before = database.sqlite.prepare("select total_changes()").pluck().get();
  expect(list(april).pending.map((o) => o.dueDate)).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);
  expect(database.sqlite.prepare("select total_changes()").pluck().get()).toBe(before);
  expect(list(april).rules[0].nextDueDate).toBe("2027-05-31");
});

it("pauses, resumes without backfill, changes cadence and archives only pending periods", () => {
  const { id } = service.create("a", rule, now, zone);
  const entry = list().pending[0];
  resolve(entry.id, { action: "skip", version: 1 });
  const april = new Date("2027-04-30T06:00Z");
  service.update("a", id, { version: 1, paused: true }, now, zone);
  expect(list(april).pendingCount).toBe(0);
  service.update("a", id, { version: 2, paused: false }, april, zone);
  expect(list(april).pendingCount).toBe(1);
  expect(service.update("a", id, { version: 3, cadence: "yearly", monthOfYear: 4 }, april, zone).nextDueDate).toBe("2028-04-30");
  expect(() => service.archive("a", id, { version: 3 }, april)).toThrow();
  service.archive("a", id, { version: 4 }, april);
  expect(list(new Date("2029-05-01")).rules).toEqual([]);
  expect(database.db.select().from(recurringExpenseOccurrences).all()).toMatchObject([{ status: "skipped" }]);
});

it.each([{ paused: true }, { dayOfMonth: 5 }])("keeps a date that came due before the edit %j", (patch) => {
  const { id } = service.create("a", rule, new Date("2027-01-30T06:00Z"), zone);
  service.update("a", id, { version: 1, ...patch }, now, zone);
  expect(list().pending.map((o) => o.dueDate)).toEqual(["2027-01-31"]);
});

it("auto-links a unique normalized payee, excludes settled transactions, and honors undo", () => {
  service.create("a", rule, now, zone);
  payment("ok");
  payment("void", { voidedAt: stamp });
  payment("other", { userId: "b" });
  payment("late", { transactionTime: "2027-02-03T16:00:00.000Z" });
  payment("early", { transactionTime: "2027-01-27T15:59:59.999Z" });
  payment("income", { type: "income" });
  payment("currency", { currency: "USD" });
  payment("amount", { amountMinor: 1 });
  const settled = list().rules[0].settled[0];
  expect(settled).toMatchObject({ status: "auto_linked", resultTransactionId: "ok" });
  resolve(settled.id, { action: "reopen", version: 2 });
  expect(list().pending[0].matches.map((m) => m.id)).toEqual(["ok"]);
  resolve(settled.id, { action: "link", version: 3, transactionId: "ok" });
  service.create("a", rule, now, zone);
  expect(list().pending[0].matches).toEqual([]);
  expect(resolve(settled.id, { action: "reopen", version: 4 }).status).toBe("pending");
});

it.each([
  [1870, "Acme", ["Acme", "Other"], 2],
  [1870, "Acme", ["Other"], 1],
  [1870, null, ["Acme"], 1],
  [null, "Acme", ["Acme", "Other"], 1],
  [null, null, ["Acme"], 0],
] as const)("keeps uncertain matches for review (%s, %s, %s)", (amountMinor, merchantName, merchants, count) => {
  service.create("a", { ...rule, merchantName, amountMinor }, now, zone);
  merchants.forEach((name) => payment(name, { merchantName: name, amountMinor: amountMinor ?? 990 }));
  expect(list().pending[0].matches).toHaveLength(count);
});

it("rejects unseen matches, stale decisions and foreign ids", () => {
  const { id } = service.create("a", rule, now, zone);
  const entry = list().pending[0];
  payment("new", { merchantName: "Other" });
  payment("foreign", { userId: "b" });
  expect(() => resolve(entry.id, post)).toThrow(expect.objectContaining({
    status: 409, occurrence: expect.objectContaining({ matches: [expect.objectContaining({ id: "new" })] }),
  }));
  expect(() => service.resolve("b", entry.id, post, now, zone)).toThrow();
  expect(() => service.update("b", id, { version: 1, paused: true }, now, zone)).toThrow();
  expect(() => resolve(entry.id, { version: 1, action: "link", transactionId: "foreign" })).toThrow();
  expect(() => service.create("a", { ...rule, categoryId: "b" }, now, zone)).toThrow();
  service.update("a", id, { version: 1, name: "Workshop" }, now, zone);
  expect(list().pending[0].name).toBe("Workshop");
  expect(() => resolve(entry.id, { action: "skip", version: 1 })).toThrow();
  expect(resolve(entry.id, { ...post, version: 2, acknowledgedTransactionIds: ["new"] }).status).toBe("posted");
});

it("requires variable amounts, records edits once and keeps provenance", () => {
  service.create("a", { ...rule, amountMinor: null, merchantName: null }, now, zone);
  const { id } = list().pending[0];
  expect(() => resolve(id, post)).toThrow(/amount/);
  const input = { ...post, amount: "12.34", categoryId: "a", date: "2027-01-30" };
  expect(() => resolve(id, { ...input, categoryId: "b" })).toThrow();
  const outcome = resolve(id, input);
  expect(resolve(id, input)).toEqual(outcome);
  expect(() => resolve(id, { action: "reopen", version: 2 })).toThrow();
  expect(database.db.select().from(transactions).all()).toMatchObject([{
    source: "manual", merchantName: "Studio", description: "Studio", amountMinor: 1234, categoryId: "a",
    transactionTime: "2027-01-30T04:00:00.000Z",
  }]);
  expect(database.db.select().from(transactionRevisions).get()?.provenanceSnapshot).toMatchObject({ kind: "recurring_expense", occurrenceId: id });
  expect(list().rules[0]).toMatchObject({ amountMinor: null, categoryId: null });
});

it.each([
  ["another amount", { ...rule, name: "Kite club" }, "Acme"],
  ["a variable amount without a payee", { ...rule, amountMinor: null, merchantName: null }, "Paper Kite"],
])("asks about posted payments of the entered amount for %s", (_, input, merchantName) => {
  service.create("a", input, now, zone);
  payment("actual", { merchantName, amountMinor: 2000, transactionTime: "2027-01-30T04:00:00.000Z" });
  const { id } = list().pending[0];
  expect(list().pending[0].matches).toEqual([]);
  const entered = { ...post, amount: "20.00" };
  expect(() => resolve(id, entered)).toThrow(expect.objectContaining({
    status: 409, code: "EXPENSE_CHANGED",
    occurrence: expect.objectContaining({ matches: [expect.objectContaining({ id: "actual", amountMinor: 2000 })] }),
  }));
  expect(database.db.select().from(transactions).all()).toHaveLength(1);
  // Installed apps reload the list after a 409 and offer its matches.
  expect(list().pending[0]).toMatchObject({ version: 1, matches: [{ id: "actual" }] });
  expect(() => resolve(id, entered)).toThrow(expect.objectContaining({ status: 409 }));
  expect(resolve(id, { ...entered, acknowledgedTransactionIds: ["actual"] }).status).toBe("posted");
  expect(database.db.select().from(transactions).all()).toHaveLength(2);
});

it("links a payment of the entered amount and offers it again after an undo", () => {
  service.create("a", rule, now, zone);
  payment("actual", { amountMinor: 2000 });
  const { id } = list().pending[0];
  expect(() => resolve(id, { action: "link", version: 1, transactionId: "actual" })).toThrow();
  expect(() => resolve(id, { ...post, amount: "20" })).toThrow(expect.objectContaining({ status: 409 }));
  expect(resolve(id, { action: "link", version: 1, transactionId: "actual" })).toMatchObject({
    status: "linked", resultTransactionId: "actual",
  });
  expect(database.db.select().from(transactions).all()).toHaveLength(1);
  resolve(id, { action: "reopen", version: 2 });
  expect(list().pending[0].matches.map((match) => match.id)).toEqual(["actual"]);
});

it.each(["skip", "link"])("forgets the old entered amount across a rule edit and undo of %s", (action) => {
  const created = service.create("a", rule, now, zone);
  payment("old", { amountMinor: 2000 });
  const { id } = list().pending[0];
  expect(() => resolve(id, { ...post, amount: "20" })).toThrow(expect.objectContaining({ code: "EXPENSE_CHANGED" }));
  resolve(id, { action, version: 1, transactionId: "old" });
  service.update("a", created.id, { version: 1, amountMinor: 2700 }, now, zone);
  resolve(id, { action: "reopen", version: 2 });

  expect(list().pending[0]).toMatchObject({ amountMinor: 2700, matches: [] });
  expect(() => resolve(id, { action: "link", version: 3, transactionId: "old" }))
    .toThrow(expect.objectContaining({ code: "EXPENSE_CHANGED" }));
});

it("asks again for each new amount and never links an entered amount by itself", () => {
  const { id: ruleId } = service.create("a", rule, now, zone);
  payment("first", { amountMinor: 2000 });
  payment("second", { amountMinor: 2100 });
  payment("late", { amountMinor: 2000, transactionTime: "2027-02-03T16:00:00.000Z" });
  payment("foreign", { amountMinor: 2000, userId: "b" });
  payment("void", { amountMinor: 2000, voidedAt: stamp });
  const { id } = list().pending[0];
  const ids = () => list().pending[0].matches.map((match) => match.id);
  expect(() => resolve(id, { ...post, amount: "20" })).toThrow(expect.objectContaining({ status: 409 }));
  expect(ids()).toEqual(["first"]);
  expect(() => resolve(id, { ...post, amount: "21", acknowledgedTransactionIds: ["first"] }))
    .toThrow(expect.objectContaining({ status: 409 }));
  expect(ids()).toEqual(["second"]);
  service.update("a", ruleId, { version: 1, amountMinor: 2200 }, now, zone);
  expect(ids()).toEqual([]);
  expect(resolve(id, { ...post, version: 2 }).status).toBe("posted");
});

it("ignores nearby payments already linked to another rule", () => {
  service.create("a", rule, now, zone);
  payment("linked", { transactionTime: "2027-01-31T04:02:00.000Z" });
  expect(list().pendingCount).toBe(0);
  service.create("a", rule, now, zone);
  expect(resolve(list().pending[0].id, post).status).toBe("posted");
});

it("posts and recategorizes two identical bills from different rules", () => {
  service.create("a", rule, now, zone);
  service.create("a", rule, now, zone);
  for (const item of list().pending) expect(resolve(item.id, post).status).toBe("posted");
  const rows = database.db.select().from(transactionRevisions).all();
  expect(rows).toHaveLength(2);
  const first = rows[0];
  expect(createLedgerTransactionService(database.db).amendTransaction("a", {
    transactionId: first.transactionId, expectedRevisionId: first.id, operationId: "category",
    facts: { ...first.factsSnapshot, categoryId: "a" }, learnCategoryRule: false,
  }).status).toBe("completed");
});

it.each(["2027-01-31T00:00Z", "2027-01-30T16:01Z"])("checks three local days either side of %s", (at) => {
  const morning = new Date(at);
  service.create("a", rule, morning, zone);
  service.resolve("a", list(morning).pending[0].id, post, morning, zone);
  const check = createDeduplicationService(database.db);
  const facts = { source: "wechat" as const, type: "expense" as const, amountMinor: 1870, currency: "CNY",
    transactionTime: "2027-02-03T15:59:59.999Z", merchantName: "Elsewhere", description: null, platformTransactionId: null };
  expect(check.checkCaptures("a", [facts])[0].reasonCode).toBe("recurring_expense_near_date");
  expect(check.check("a", { ...facts, transactionTime: "2027-02-03T16:00:00.000Z" }).status).toBe("unique");
  expect(check.check("a", { ...facts, transactionTime: "2027-01-27T15:59:59.999Z" }).status).toBe("unique");
  expect(check.check("a", { ...facts, transactionTime: "2027-01-27T16:00:00.000Z" }).status).toBe("possible_duplicate");
  database.db.update(transactions).set({ voidedAt: stamp }).run();
  expect(check.check("a", facts).status).toBe("unique");
});

it("allows note edits near a fixed expense but reviews a change of time", () => {
  const ledger = createLedgerTransactionService(database.db);
  const facts = { type: "expense" as const, currency: "CNY", amountMinor: 1870, merchantName: "Cafe",
    categoryId: null, description: null, paymentMethod: null, transactionTime: stamp };
  ledger.confirmPosting("a", { identity: { id: "ordinary", version: 1 }, items: [
    { sourceItemRef: "ordinary", decision: "post", candidate: { facts, provenance: { kind: "manual" } } },
  ] });
  const first = database.db.select().from(transactionRevisions).get()!;
  service.create("a", rule, now, zone);
  resolve(list().pending[0].id, { ...post, acknowledgedTransactionIds: [first.transactionId] });
  const command = { transactionId: first.transactionId, expectedRevisionId: first.id, learnCategoryRule: false };
  expect(ledger.amendTransaction("a", { ...command, operationId: "time",
    facts: { ...facts, transactionTime: "2027-01-31T05:00:00.000Z" } }).status).toBe("needs_review");
  expect(ledger.amendTransaction("a", { ...command, operationId: "note",
    facts: { ...facts, description: "Lunch" } }).status).toBe("completed");
});

it("uses now before local noon, and a one-off amount does not edit the rule", () => {
  const morning = new Date("2027-01-30T16:01Z");
  service.create("a", rule, morning, zone);
  const entry = list(morning).pending[0];
  service.resolve("a", entry.id, { ...post, amount: "4.56" }, morning, zone);
  expect(database.db.select().from(transactions).get()).toMatchObject({
    amountMinor: 456, transactionTime: morning.toISOString(),
  });
  expect(list().rules[0].amountMinor).toBe(1870);
});

it("posts separately only after acknowledging a possible ledger duplicate", () => {
  service.create("a", { ...rule, merchantName: null }, now, zone);
  payment("near", { merchantName: null, transactionTime: "2027-01-31T04:00:20.000Z" });
  const entry = list().pending[0];
  expect(() => resolve(entry.id, post)).toThrow(expect.objectContaining({ status: 409 }));
  expect(list().pendingCount).toBe(1);
  expect(resolve(entry.id, { ...post, acknowledgedTransactionIds: ["near"] }).status).toBe("posted");
  expect(database.db.select().from(transactions).all()).toHaveLength(2);
  expect(database.db.select().from(transactionRevisions).get()?.duplicateOverride?.assessmentDigest).toBeTruthy();
});

it("does not backfill a new yearly rule and resuming on a skipped day advances to next year", () => {
  const yearly = { ...rule, cadence: "yearly", monthOfYear: 1, dayOfMonth: 30 };
  const created = service.create("a", yearly, now, zone);
  expect(created.nextDueDate).toBe("2028-01-30");
  const due = new Date("2028-01-30T06:00Z");
  const entry = list(due).pending[0];
  service.resolve("a", entry.id, { action: "skip", version: 1 }, due, zone);
  service.update("a", created.id, { paused: true, version: 1 }, due, zone);
  expect(service.update("a", created.id, { paused: false, version: 2 }, due, zone).nextDueDate).toBe("2029-01-30");
  service.resolve("a", entry.id, { action: "reopen", version: 2 }, due, zone);
  expect(list(due).pending[0]).toMatchObject({ id: entry.id, autoLinkAllowed: false });
});

it("keeps earlier auto-links visible and reversible, including voided payments", () => {
  service.create("a", rule, now, zone);
  payment("old");
  list();
  database.db.update(transactions).set({ voidedAt: stamp }).run();
  const feb = new Date("2027-02-28T06:00Z");
  resolve(list(feb).pending[0].id, { action: "skip", version: 1 });
  const history = list(feb).rules[0].settled;
  expect(history).toMatchObject([
    { dueDate: "2027-02-28", status: "skipped", transactionVoided: false },
    { dueDate: "2027-01-31", status: "auto_linked", transactionVoided: true },
  ]);
  resolve(history[1].id, { action: "reopen", version: history[1].version });
  expect(list(feb).pending[0].dueDate).toBe("2027-01-31");
});

it("limits history to the twelve latest settled dates", () => {
  service.create("a", rule, now, zone);
  const later = new Date("2028-01-31T06:00Z");
  for (const item of list(later).pending) resolve(item.id, { action: "skip", version: 1 });
  const history = list(later).rules[0].settled;
  expect(history).toHaveLength(12);
  expect(history[0].dueDate).toBe("2028-01-31");
  expect(history[11].dueDate).toBe("2027-02-28");
});

it("checks retries against the morning posting even after an amendment", () => {
  const morning = new Date("2027-01-30T16:01Z");
  service.create("a", rule, morning, zone);
  const { id } = list(morning).pending[0];
  const posted = service.resolve("a", id, post, morning, zone);
  const first = database.db.select().from(transactionRevisions).get()!;
  expect(createLedgerTransactionService(database.db).amendTransaction("a", {
    transactionId: first.transactionId, expectedRevisionId: first.id, operationId: "amend",
    facts: { ...first.factsSnapshot, categoryId: "a", amountMinor: 1900 }, learnCategoryRule: false,
  }).status).toBe("completed");
  expect(resolve(id, { ...post, amount: "18.70", categoryId: null })).toEqual(posted);
  for (const patch of [{ amount: "19" }, { date: "2027-01-30" }, { categoryId: "a" }]) {
    expect(() => resolve(id, { ...post, ...patch })).toThrow(expect.objectContaining({ status: 409 }));
  }
});

it("can pause after the selected category changes kind", () => {
  const { id } = service.create("a", { ...rule, categoryId: "a" }, now, zone);
  database.db.update(categories).set({ kind: "income" }).run();
  expect(service.update("a", id, { version: 1, paused: true }, now, zone).pausedAt).toBe(stamp);
  expect(() => service.update("a", id, { version: 2, categoryId: "b" }, now, zone)).toThrow();
});
