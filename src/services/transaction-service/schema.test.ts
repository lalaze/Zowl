import { describe, expect, it } from "vitest";
import type { z } from "zod";

import { localizeFieldErrors } from "@/lib/i18n/server-messages";
import {
  bulkVoidSchema,
  transactionAmendmentInputSchema,
  transactionInputSchema,
  transactionListQuerySchema,
  transactionUpdateSchema,
  transactionVoidInputSchema,
} from "@/services/transaction-service/schema";

/** The field errors a Chinese client receives in a 422 response. */
function zhFieldErrors(schema: z.ZodType, value: unknown) {
  const result = schema.safeParse(value);
  if (result.success) throw new Error("expected validation to fail");
  return localizeFieldErrors(result.error.flatten().fieldErrors, "zh");
}

const input = {
  type: "expense",
  amount: "35.80",
  currency: "CNY",
  merchantName: "Mountain Cafe",
  description: "Latte",
  categoryId: "food",
  transactionTime: "2026-07-15T04:30:00.000Z",
  paymentMethod: "Alipay balance",
};

describe("transaction input", () => {
  it("trims text, turns blanks into null, defaults to CNY and stores the time in UTC", () => {
    expect(
      transactionInputSchema.parse({
        type: "income",
        amount: " 35.80 ",
        merchantName: "  Mountain Cafe ",
        description: "   ",
        categoryId: null,
        transactionTime: "2026-07-15T12:30:00+08:00",
        paymentMethod: "",
      }),
    ).toEqual({
      type: "income",
      amount: "35.80",
      currency: "CNY",
      merchantName: "Mountain Cafe",
      description: null,
      categoryId: null,
      transactionTime: "2026-07-15T04:30:00.000Z",
      paymentMethod: null,
    });
  });

  it("upper-cases a currency code", () => {
    expect(transactionInputSchema.parse({ ...input, currency: " usd " }).currency).toBe("USD");
  });

  it("rejects a blank or over-long amount with the message the user sees", () => {
    expect(zhFieldErrors(transactionInputSchema, { ...input, amount: "   " })).toEqual({
      amount: ["请输入金额"],
    });
    expect(zhFieldErrors(transactionInputSchema, { ...input, amount: "1".repeat(25) })).toEqual({
      amount: ["金额过长"],
    });
    expect(transactionInputSchema.parse({ ...input, amount: "1".repeat(24) }).amount).toBe("1".repeat(24));
  });

  it("rejects currencies that are not three letters or lack two decimal places", () => {
    for (const currency of ["US", "EURO", "XEUR"]) {
      expect(zhFieldErrors(transactionInputSchema, { ...input, currency }).currency).toContain(
        "币种必须是三位字母代码",
      );
    }
    expect(zhFieldErrors(transactionInputSchema, { ...input, currency: "JPY" })).toEqual({
      currency: ["仅支持两位小数的币种"],
    });
  });

  it.each([
    ["merchantName", 120],
    ["description", 240],
    ["categoryId", 80],
    ["paymentMethod", 80],
  ])("accepts %s up to %i characters", (field, length) => {
    expect(transactionInputSchema.parse({ ...input, [field]: "x".repeat(length) })).toMatchObject({
      [field]: "x".repeat(length),
    });
    expect(
      Object.keys(zhFieldErrors(transactionInputSchema, { ...input, [field]: "x".repeat(length + 1) })),
    ).toEqual([field]);
  });

  it.each(["2026-07-15", "2026-07-15T04:30:00", "not a time"])(
    "rejects %s, which does not name an instant",
    (transactionTime) => {
      expect(Object.keys(zhFieldErrors(transactionInputSchema, { ...input, transactionTime }))).toEqual([
        "transactionTime",
      ]);
    },
  );

  it("learns a category rule only when asked to", () => {
    expect(transactionUpdateSchema.parse(input).learnCategoryRule).toBe(false);
    expect(transactionUpdateSchema.parse({ ...input, learnCategoryRule: true }).learnCategoryRule).toBe(true);
  });
});

describe("amendment, void and bulk void input", () => {
  const amendment = { ...input, expectedRevisionId: "revision-1", operationId: "operation-1" };

  it("trims revision and operation IDs and leaves the duplicate override optional", () => {
    expect(
      transactionAmendmentInputSchema.parse({
        ...amendment,
        expectedRevisionId: " revision-1 ",
        operationId: " operation-1 ",
      }),
    ).toMatchObject({
      expectedRevisionId: "revision-1",
      operationId: "operation-1",
      learnCategoryRule: false,
    });
    expect(transactionAmendmentInputSchema.parse(amendment).duplicateOverride).toBeUndefined();
    expect(
      transactionAmendmentInputSchema.parse({
        ...amendment,
        duplicateOverride: { assessmentDigest: ` ${"d".repeat(128)} ` },
      }).duplicateOverride,
    ).toEqual({ assessmentDigest: "d".repeat(128) });
  });

  it.each([
    ["empty", ""],
    ["blank", "   "],
    ["longer than 128 characters", "d".repeat(129)],
  ])("rejects an %s duplicate assessment digest", (_, assessmentDigest) => {
    expect(
      transactionAmendmentInputSchema.safeParse({ ...amendment, duplicateOverride: { assessmentDigest } }).success,
    ).toBe(false);
  });

  it.each([
    ["amendment", transactionAmendmentInputSchema, amendment, "expectedRevisionId"],
    ["amendment", transactionAmendmentInputSchema, amendment, "operationId"],
    ["void", transactionVoidInputSchema, { expectedRevisionId: "revision-1", operationId: "operation-1" }, "expectedRevisionId"],
    ["void", transactionVoidInputSchema, { expectedRevisionId: "revision-1", operationId: "operation-1" }, "operationId"],
  ] as const)("requires a %s %s of 1 to 160 characters", (_, schema, valid, field) => {
    expect(schema.parse({ ...valid, [field]: "r".repeat(160) })).toMatchObject({ [field]: "r".repeat(160) });
    for (const value of ["", "   ", "r".repeat(161)]) {
      expect(Object.keys(zhFieldErrors(schema, { ...valid, [field]: value }))).toEqual([field]);
    }
  });

  it("voids between 1 and 100 targets in one request", () => {
    const target = (index: number) => ({ transactionId: ` tx-${index} `, expectedRevisionId: ` rev-${index} ` });
    const hundred = Array.from({ length: 100 }, (_, index) => target(index));

    expect(bulkVoidSchema.parse({ operationId: " bulk-1 ", targets: [target(1)] })).toEqual({
      operationId: "bulk-1",
      targets: [{ transactionId: "tx-1", expectedRevisionId: "rev-1" }],
    });
    expect(bulkVoidSchema.parse({ operationId: "bulk-1", targets: hundred }).targets).toHaveLength(100);
    for (const targets of [[], [...hundred, target(100)]]) {
      expect(Object.keys(zhFieldErrors(bulkVoidSchema, { operationId: "bulk-1", targets }))).toEqual(["targets"]);
    }
  });

  it.each([
    ["operation ID", { operationId: "" }],
    ["operation ID", { operationId: "o".repeat(161) }],
    ["transaction ID", { targets: [{ transactionId: " ", expectedRevisionId: "rev-1" }] }],
    ["transaction ID", { targets: [{ transactionId: "t".repeat(161), expectedRevisionId: "rev-1" }] }],
    ["revision ID", { targets: [{ transactionId: "tx-1", expectedRevisionId: "" }] }],
    ["revision ID", { targets: [{ transactionId: "tx-1", expectedRevisionId: "r".repeat(161) }] }],
  ])("rejects a bulk void with an invalid %s", (_, change) => {
    expect(
      bulkVoidSchema.safeParse({
        operationId: "bulk-1",
        targets: [{ transactionId: "tx-1", expectedRevisionId: "rev-1" }],
        ...change,
      }).success,
    ).toBe(false);
  });

  it("accepts bulk void IDs of exactly 160 characters", () => {
    expect(
      bulkVoidSchema.safeParse({
        operationId: "o".repeat(160),
        targets: [{ transactionId: "t".repeat(160), expectedRevisionId: "r".repeat(160) }],
      }).success,
    ).toBe(true);
  });
});

describe("transaction list query", () => {
  it("treats empty query parameters as absent and defaults to page 1 of 20", () => {
    expect(
      transactionListQuerySchema.parse({
        dateFrom: "",
        dateTo: " ",
        categoryId: "",
        uncategorized: "",
        currency: "",
        source: "",
        type: "",
        keyword: "  ",
        page: "",
        limit: " ",
      }),
    ).toEqual({ page: 1, limit: 20 });
  });

  it("reads filters from query-string values", () => {
    expect(
      transactionListQuerySchema.parse({
        dateFrom: "2026-07-01",
        dateTo: "2026-07-31",
        categoryId: " food-a ",
        uncategorized: "false",
        currency: " usd ",
        source: "alipay",
        type: "refund",
        keyword: " cafe ",
        page: "3",
        limit: "50",
      }),
    ).toEqual({
      dateFrom: "2026-07-01",
      dateTo: "2026-07-31",
      categoryId: "food-a",
      uncategorized: false,
      currency: "USD",
      source: "alipay",
      type: "refund",
      keyword: "cafe",
      page: 3,
      limit: 50,
    });
    expect(transactionListQuerySchema.parse({ uncategorized: "true" }).uncategorized).toBe(true);
  });

  it.each([
    ["page", "1"],
    ["page", "100000"],
    ["limit", "1"],
    ["limit", "100"],
  ])("accepts %s %s", (field, value) => {
    expect(transactionListQuerySchema.parse({ [field]: value })[field as "page" | "limit"]).toBe(Number(value));
  });

  it.each([
    ["page", "0"],
    ["page", "100001"],
    ["page", "2.5"],
    ["limit", "0"],
    ["limit", "abc"],
    ["uncategorized", "yes"],
    ["type", "loan"],
    ["dateFrom", "2026-07"],
    ["categoryId", "c".repeat(81)],
  ])("rejects %s %s", (field, value) => {
    expect(Object.keys(zhFieldErrors(transactionListQuerySchema, { [field]: value }))).toEqual([field]);
  });

  it.each(["US", "USDX", "XUSD"])("rejects the currency filter %s, which is not a three-letter code", (currency) => {
    expect(zhFieldErrors(transactionListQuerySchema, { currency })).toEqual({
      currency: ["币种必须是三位字母代码"],
    });
  });

  it("accepts a one-day or open-ended date range", () => {
    for (const range of [
      { dateFrom: "2026-07-15", dateTo: "2026-07-15" },
      { dateFrom: "2026-07-15" },
      { dateTo: "2026-07-15" },
    ]) {
      expect(transactionListQuerySchema.parse(range)).toMatchObject(range);
    }
  });

  it("reports a reversed date range on the end date", () => {
    expect(
      zhFieldErrors(transactionListQuerySchema, { dateFrom: "2026-07-16", dateTo: "2026-07-15" }),
    ).toEqual({ dateTo: ["结束日期不能早于开始日期"] });
  });

  it("reports a specific category combined with uncategorized on the category", () => {
    expect(
      zhFieldErrors(transactionListQuerySchema, { uncategorized: "true", categoryId: "food-a" }),
    ).toEqual({ categoryId: ["不能同时筛选未分类和具体分类"] });
    expect(
      transactionListQuerySchema.parse({ uncategorized: "false", categoryId: "food-a" }).categoryId,
    ).toBe("food-a");
  });
});
