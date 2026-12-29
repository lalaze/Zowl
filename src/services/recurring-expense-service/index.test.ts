import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createDatabase } from "@/db/client";
import { categories, recurringExpenseOccurrences, transactions, transactionRevisions, users } from "@/db/schema";
import { createDeduplicationService } from "@/services/deduplication-service";
import { createRecurringExpenseService } from "./index";

const zone = "Asia/Shanghai";
const now = new Date("2027-01-31T06:00Z");
const stamp = now.toISOString();
const rule = { name: "Studio", dayOfMonth: 31, monthOfYear: null, cadence: "monthly",
  amountMinor: 1870, merchantName: "Acme", categoryId: null };
const post = { action: "post", version: 1, date: "2027-01-31" };
let database: ReturnType<typeof createDatabase>;
let service: ReturnType<typeof createRecurringExpenseService>;
const list = (date = now) => service.list("a", date, zone);
const resolve = (id: string, input: unknown) => service.resolve("a", id, input, now, zone);

beforeEach(() => {
  database = createDatabase(":memory:");
  migrate(database.db, { migrationsFolder: "drizzle" });
  service = createRecurringExpenseService(database.db);
  for (const id of ["a", "b"]) {
    database.db.insert(users).values({ id, displayName: id, email: id + "@example.com", passwordHash: "test",
      timezone: zone, createdAt: stamp, updatedAt: stamp }).run();
    database.db.insert(categories).values({ id, userId: id, name: "Other", kind: "expense",
      icon: "Tags", color: "#777777", sortOrder: 0, createdAt: stamp, updatedAt: stamp }).run();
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
  const settled = list().rules[0].latestSettled!;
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

it("posts distinct same-price rules, rolls back exact conflicts and guards later captures", () => {
  for (const name of ["Studio", "Garden", "Studio"]) {
    service.create("a", { ...rule, name, merchantName: null }, now, zone);
  }
  const [first, second, third] = list().pending;
  resolve(first.id, post);
  resolve(second.id, post);
  expect(() => resolve(third.id, post)).toThrow(/ledger/);
  expect(list().pendingCount).toBe(1);
  const check = createDeduplicationService(database.db);
  const facts = { source: "wechat" as const, type: "expense" as const, amountMinor: 1870, currency: "CNY",
    transactionTime: "2027-02-03T16:00:00.000Z", merchantName: "Elsewhere", description: null, platformTransactionId: null };
  expect(check.checkCaptures("a", [facts])[0].reasonCode).toBe("recurring_expense_near_date");
  expect(check.check("a", { ...facts, transactionTime: "2027-02-03T16:00:00.001Z" }).status).toBe("unique");
  database.db.update(transactions).set({ voidedAt: stamp }).run();
  expect(check.check("a", facts).status).toBe("unique");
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

it("keeps a possible ledger duplicate pending even after match acknowledgement", () => {
  service.create("a", { ...rule, merchantName: null }, now, zone);
  payment("near", { merchantName: rule.name, transactionTime: "2027-01-31T04:04:00.000Z" });
  const entry = list().pending[0];
  expect(() => resolve(entry.id, { ...post, acknowledgedTransactionIds: ["near"] })).toThrow(/ledger/);
  expect(list().pendingCount).toBe(1);
  expect(database.db.select().from(transactions).all()).toHaveLength(1);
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
