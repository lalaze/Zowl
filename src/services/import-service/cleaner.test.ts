import { describe, expect, it } from "vitest";

import { localizeServerMessage } from "@/lib/i18n/server-messages";
import {
  cleanParsedTransaction,
  importItemEditSchema,
  parseChinaTransactionTime,
} from "@/services/import-service/cleaner";
import type { ParsedTransaction } from "@/services/import-service/types";

describe("import cleaner", () => {
  it("normalizes money, type and China local time", () => {
    const result = cleanParsedTransaction({
      rowNumber: 2,
      rawData: {},
      source: "wechat",
      type: "支出",
      amount: "￥1,234.50元",
      transactionTime: "2026-07-15 12:30:00",
      merchantName: "  山岚  咖啡  ",
      status: "支付成功",
    });

    expect(result.errors).toEqual([]);
    expect(result.data).toMatchObject({
      type: "expense",
      amount: "1234.50",
      amountMinor: 123450,
      transactionTime: "2026-07-15T04:30:00.000Z",
      merchantName: "山岚 咖啡",
    });
  });

  it("recognizes refunds before generic income labels", () => {
    const result = cleanParsedTransaction({
      rowNumber: 2,
      rawData: {},
      source: "alipay",
      type: "收入",
      amount: "35.80",
      transactionTime: "2026-07-15 12:30:00",
      status: "退款成功",
    });
    expect(result.data.type).toBe("refund");
  });

  it("marks missing required data and closed transactions for skipping", () => {
    const missing = cleanParsedTransaction({
      rowNumber: 2,
      rawData: {},
      source: "other",
    });
    expect(missing.errors.map((error) => error.code)).toEqual([
      "MISSING_TYPE",
      "INVALID_AMOUNT",
      "INVALID_TIME",
    ]);
    expect(missing.shouldSkip).toBe(true);

    const closed = cleanParsedTransaction({
      rowNumber: 3,
      rawData: {},
      source: "alipay",
      type: "支出",
      amount: "10.00",
      transactionTime: "2026-07-15 12:30:00",
      status: "交易关闭",
    });
    expect(closed.warnings[0]?.code).toBe("MISSING_MERCHANT");
    expect(closed.warnings.some((warning) => warning.code === "NON_SETTLED_STATUS")).toBe(true);
    expect(closed.shouldSkip).toBe(true);
  });

  it("rejects impossible calendar dates", () => {
    expect(parseChinaTransactionTime("2026-02-30 12:00:00")).toBeNull();
  });

  it("rejects currencies outside the MVP's fixed two-decimal model", () => {
    const result = cleanParsedTransaction({
      rowNumber: 2,
      rawData: {},
      source: "other",
      type: "支出",
      amount: "35.801",
      currency: "BHD",
      transactionTime: "2026-07-15 12:30:00",
    });

    expect(result.errors).toEqual([
      expect.objectContaining({ code: "UNSUPPORTED_CURRENCY" }),
    ]);
    expect(result.shouldSkip).toBe(true);
  });
});

const parsedRow = (
  overrides: Partial<ParsedTransaction> = {},
): ParsedTransaction => ({
  rowNumber: 2,
  rawData: {},
  source: "alipay",
  type: "支出",
  amount: "35.80",
  transactionTime: "2026-07-15 12:30:00",
  merchantName: "Mountain Cafe",
  status: "交易成功",
  ...overrides,
});

const issues = (result: ReturnType<typeof cleanParsedTransaction>) =>
  result.errors.map(({ field, code }) => `${field}:${code}`);

const warningCodes = (result: ReturnType<typeof cleanParsedTransaction>) =>
  result.warnings.map((warning) => warning.code);

describe("transaction type", () => {
  it.each([
    [{ type: "支出" }, "expense"],
    [{ type: "已支出" }, "expense"],
    [{ type: "Expense" }, "expense"],
    [{ type: "ＥＸＰＥＮＳＥ" }, "expense"],
    [{ type: "收入" }, "income"],
    [{ type: "已收入" }, "income"],
    [{ type: "INCOME" }, "income"],
    [{ type: undefined, description: "七月工资" }, "income"],
    [{ type: "不计收支" }, "transfer"],
    [{ type: undefined, description: "转账给朋友" }, "transfer"],
    [{ type: "Transfer" }, "transfer"],
    [{ type: "Excluded from income and expenses" }, "transfer"],
    [{ type: "Refund" }, "refund"],
    [{ type: "收入", status: "退款成功" }, "refund"],
    [{ type: "不计收支", description: "订单退款" }, "refund"],
    [{ type: "Income", description: "expense reimbursement" }, "income"],
    [{ type: "支出", status: "已全额退款" }, "expense"],
    [{ type: "支出", status: "已退款(￥30.00)" }, "expense"],
    [{ type: "Expense", description: "Non-refundable ticket" }, "expense"],
    [{ type: "Expense", amount: "-30.00", description: "Non-refundable ticket" }, "expense"],
    [{ type: "支出", amount: "-88.00", description: "不可退款机票" }, "expense"],
    [{ type: "支出", status: "退款成功" }, "refund"],
    [{ type: "Expense", amount: "-30.00", description: "Refund: Headphones" }, "refund"],
    [{ type: "Expense", amount: "−30.00", description: "Refund: Headphones" }, "refund"],
    [{ type: "Expense", amount: "(30.00)", description: "Refund: Headphones" }, "refund"],
    [{ type: "支出", description: "收入证明打印" }, "expense"],
    [{ type: "支出", description: "转账备注:房租" }, "transfer"],
  ] as const)("reads %j as %s", (overrides, expected) => {
    const result = cleanParsedTransaction(parsedRow(overrides));
    expect(result.data.type).toBe(expected);
    expect(result.errors).toEqual([]);
  });

  it("reports a row whose direction cannot be told", () => {
    const result = cleanParsedTransaction(
      parsedRow({ type: "其他", status: "交易成功", description: "Latte" }),
    );
    expect(result.data.type).toBeNull();
    expect(issues(result)).toEqual(["type:MISSING_TYPE"]);
    expect(result.shouldSkip).toBe(true);
  });
});

describe("amount", () => {
  it.each([
    ["35.80", "35.80", 3580],
    ["35.8", "35.80", 3580],
    ["0.01", "0.01", 1],
    ["¥ 6.20", "6.20", 620],
    ["￥1,234.50元", "1234.50", 123450],
    ["３５.８０", "35.80", 3580],
    ["-35.80", "35.80", 3580],
    ["−35.80", "35.80", 3580],
    ["+35.80", "35.80", 3580],
    ["(35.80)", "35.80", 3580],
    ["18,500.00", "18500.00", 1850000],
  ])("reads %s as %s (%i minor units)", (amount, decimal, minor) => {
    const result = cleanParsedTransaction(parsedRow({ amount }));
    expect(result.errors).toEqual([]);
    expect(result.data.amount).toBe(decimal);
    expect(result.data.amountMinor).toBe(minor);
  });

  it.each([["0.00"], ["0"], ["35.801"], ["abc"], ["1.2.3"], ["12-30"], ["1+2"], ["1(35.80)"], ["(3)5.80"], [""], ["   "], [undefined]])(
    "rejects %j as an amount",
    (amount) => {
      const result = cleanParsedTransaction(parsedRow({ amount }));
      expect(issues(result)).toEqual(["amount:INVALID_AMOUNT"]);
      expect(result.data.amount).toBe("");
      expect(result.data.amountMinor).toBeNull();
      expect(result.shouldSkip).toBe(true);
    },
  );
});

describe("currency", () => {
  it("defaults to CNY and reads other two-decimal currencies in upper case", () => {
    expect(cleanParsedTransaction(parsedRow()).data.currency).toBe("CNY");

    const usd = cleanParsedTransaction(
      parsedRow({ currency: " usd ", amount: "12.34" }),
    );
    expect(usd.errors).toEqual([]);
    expect(usd.data).toMatchObject({
      currency: "USD",
      amount: "12.34",
      amountMinor: 1234,
    });
  });

  it.each([["人民币"], ["人民币元"], ["人民币（元）"]])("reads %s as CNY", (currency) => {
    const result = cleanParsedTransaction(parsedRow({ currency }));
    expect(result.errors).toEqual([]);
    expect(result.data).toMatchObject({ currency: "CNY", amountMinor: 3580 });
  });

  it("rejects a zero-decimal currency without also blaming the amount", () => {
    const result = cleanParsedTransaction(
      parsedRow({ currency: "JPY", amount: "500" }),
    );
    expect(issues(result)).toEqual(["currency:UNSUPPORTED_CURRENCY"]);
    expect(result.data).toMatchObject({
      currency: "JPY",
      amount: "",
      amountMinor: null,
    });
    expect(result.shouldSkip).toBe(true);
  });
});

describe("China local transaction time", () => {
  it.each([
    ["2026-07-15 12:30:00", "2026-07-15T04:30:00.000Z"],
    ["2026/07/15 12:30", "2026-07-15T04:30:00.000Z"],
    ["2026.7.5 8:05:09", "2026-07-05T00:05:09.000Z"],
    ["2026年7月15日 12:30:00", "2026-07-15T04:30:00.000Z"],
    ["2026-07-15T12:30:00", "2026-07-15T04:30:00.000Z"],
    [" 2026-07-15 12:30:00 ", "2026-07-15T04:30:00.000Z"],
    ["２０２６-０７-１５ １２:３０:００", "2026-07-15T04:30:00.000Z"],
    ["2026-07-15 1230", "2026-07-15T04:30:00.000Z"],
    ["2026-07-15 123045", "2026-07-15T04:30:45.000Z"],
    ["2026-07-15 07:59:59", "2026-07-14T23:59:59.000Z"],
    ["2026-07-15 08:00:00", "2026-07-15T00:00:00.000Z"],
    ["2027-01-01 07:59:59", "2026-12-31T23:59:59.000Z"],
    ["2024-02-29 12:00:00", "2024-02-29T04:00:00.000Z"],
    ["2026-04-30 23:59:59", "2026-04-30T15:59:59.000Z"],
    ["2026-12-31 00:00:00", "2026-12-30T16:00:00.000Z"],
    ["2026-01-01 00:00:00", "2025-12-31T16:00:00.000Z"],
  ])("reads %s as %s", (value, expected) => {
    expect(parseChinaTransactionTime(value)).toBe(expected);
  });

  it.each([
    ["2026-07-15T12:30:00+08:00", "2026-07-15T04:30:00.000Z"],
    ["2026-07-15T12:30:00+0800", "2026-07-15T04:30:00.000Z"],
    ["2026-07-15T04:30:00Z", "2026-07-15T04:30:00.000Z"],
    ["2026-07-15T04:30:00z", "2026-07-15T04:30:00.000Z"],
    ["2026-07-15T00:30:00-04:00", "2026-07-15T04:30:00.000Z"],
    ["2026-07-15 12:30:00 +08:00", "2026-07-15T04:30:00.000Z"],
    ["2026-07-15T12:30+08:00", "2026-07-15T04:30:00.000Z"],
    ["Wed Jul 15 2026 12:30:00 GMT+0800", "2026-07-15T04:30:00.000Z"],
    ["2026-07-15T12:30:00.250+08:00", "2026-07-15T04:30:00.250Z"],
    ["2026-07-15 12:30:00.5 +0800", "2026-07-15T04:30:00.500Z"],
    ["2026-07-15T10:00:00+05:30", "2026-07-15T04:30:00.000Z"],
    ["2026-07-15T23:30:00-04:00", "2026-07-16T03:30:00.000Z"],
    ["2026-12-31T23:59:59-10:00", "2027-01-01T09:59:59.000Z"],
    ["2024-02-29T12:00:00+08:00", "2024-02-29T04:00:00.000Z"],
    ["2026-07-15t12:30:00+08:00", "2026-07-15T04:30:00.000Z"],
    ["2026-07-15  12:30:00 +0800", "2026-07-15T04:30:00.000Z"],
    ["2026-07-15 1:30:00 PM +0800", "2026-07-15T05:30:00.000Z"],
    ["2026-07-15 1:30:00PM +0800", "2026-07-15T05:30:00.000Z"],
    ["2026-07-15 12:30:00 AM +0800", "2026-07-14T16:30:00.000Z"],
    ["2026-07-15 12:30:00 PM +0800", "2026-07-15T04:30:00.000Z"],
    ["2026-07-15T12:30:00.123456+08:00", "2026-07-15T04:30:00.123Z"],
    ["2026-07-15T12:00:00+23:59", "2026-07-14T12:01:00.000Z"],
    ["2026-07-15 12:30:00 GMT+0800", "2026-07-15T04:30:00.000Z"],
    ["Jul 15 2026 12:30:00 +0800", "2026-07-15T04:30:00.000Z"],
    ["Wed, 15 Jul 2026 12:30:00 +0800", "2026-07-15T04:30:00.000Z"],
    ["Wed, 15 Jul 2026 12:30 +0800", "2026-07-15T04:30:00.000Z"],
    ["15 Jul 2026 12:30:00 GMT+0800", "2026-07-15T04:30:00.000Z"],
    ["15 Jul 2026 12:30 GMT+0800", "2026-07-15T04:30:00.000Z"],
    ["15 Jul 2026 04:30 Z", "2026-07-15T04:30:00.000Z"],
  ])("keeps the offset written in %s", (value, expected) => {
    expect(parseChinaTransactionTime(value)).toBe(expected);
  });

  it.each([
    ["2026-00-15 12:00:00"],
    ["2026-13-01 12:00:00"],
    ["2026-07-00 12:00:00"],
    ["2026-07-32 12:00:00"],
    ["2026-04-31 12:00:00"],
    ["2026-02-29 12:00:00"],
    ["2026-07-15 24:00:00"],
    ["2026-07-15 12:60:00"],
    ["2026-07-15 12:30:60"],
    ["0026-07-15 12:00:00"],
    ["02026-07-15 12:00:00"],
    ["2026-07-15 12:30:00x"],
    ["15/07/2026 12:30:00"],
    ["2026-07-15 12:30:00 UTC"],
    ["2026-02-30T12:00:00+08:00"],
    ["2026-04-31T12:00:00Z"],
    ["2026-02-29 12:00:00 +0800"],
    ["2026/04/31 12:00 +0800"],
    ["2026-07-15T24:00:00+08:00"],
    ["2026-07-15T12:60:00Z"],
    ["2026-02-30t12:00:00+08:00"],
    ["2026-02-30  12:00:00 +0800"],
    ["02/30/2026 12:00:00 +0800"],
    ["Wed Feb 30 2026 12:00:00 GMT+0800"],
    ["Wed, 30 Feb 2026 12:30:00 +0800"],
    ["2026-02-30 12:30:00 GMT+0800"],
    ["Apr 31 2026 12:00:00 +0800"],
    ["Wed Jul 15 2026 25:30:00 GMT+0800"],
    ["Wed Jul 15 2026 12:30:00 GMT+2400"],
    ["2026-07-15T12:00:00+24:00"],
    ["2026-07-15T12:00:00+08:60"],
    ["2026-07-15 0:30:00 AM +0800"],
    ["2026-07-15 13:00:00 PM +0800"],
    ["x 2026-07-15T12:30:00+08:00"],
    ["2026-07-15T12:30:00+08:00 x"],
    ["x Wed Jul 15 2026 12:30:00 GMT+0800"],
    ["Wed Jul 15 2026 12:30:00 GMT+0800 x"],
    ["not a timeZ"],
    [""],
    [undefined],
  ])("rejects %j", (value) => {
    expect(parseChinaTransactionTime(value)).toBeNull();
  });

  it("never invents a time of day for a date-only value", () => {
    expect(parseChinaTransactionTime("2026-07-15")).toBeNull();
    expect(parseChinaTransactionTime("2026-07-15Z")).toBeNull();
    expect(parseChinaTransactionTime("2026-07-15+08:00")).toBeNull();
    expect(parseChinaTransactionTime("15 Jul 2026 GMT+0800")).toBeNull();
    expect(parseChinaTransactionTime("2026年7月15日")).toBeNull();
    expect(parseChinaTransactionTime("2026-07-15 00:00")).toBe(
      "2026-07-14T16:00:00.000Z",
    );

    const result = cleanParsedTransaction(
      parsedRow({ transactionTime: "2026/07/15" }),
    );
    expect(issues(result)).toEqual(["transactionTime:INVALID_TIME"]);
    expect(result.shouldSkip).toBe(true);
  });

  it("reports a missing or invalid time as an error on the row", () => {
    const result = cleanParsedTransaction(
      parsedRow({ transactionTime: "2026-07-32 12:00:00" }),
    );
    expect(issues(result)).toEqual(["transactionTime:INVALID_TIME"]);
    expect(result.data.transactionTime).toBeNull();
    expect(result.shouldSkip).toBe(true);
  });
});

describe("cleaned row", () => {
  it("normalizes every field of a settled payment and keeps it importable", () => {
    const result = cleanParsedTransaction({
      rowNumber: 7,
      rawData: { 交易对方: "Mountain Cafe" },
      source: "wechat",
      type: "支出",
      amount: "¥35.80",
      currency: "cny",
      merchantName: "Ｍｏｕｎｔａｉｎ\tCafe",
      description: "  Latte \n coffee ",
      transactionTime: "2026-07-15 12:30:00",
      paymentMethod: " 零钱 ",
      platformTransactionId: " WX20260715001\t",
      status: " 支付成功 ",
    });

    expect(result).toEqual({
      data: {
        type: "expense",
        amount: "35.80",
        amountMinor: 3580,
        currency: "CNY",
        merchantName: "Mountain Cafe",
        description: "Latte coffee",
        categoryId: null,
        categoryName: null,
        transactionTime: "2026-07-15T04:30:00.000Z",
        source: "wechat",
        paymentMethod: "零钱",
        platformTransactionId: "WX20260715001",
        status: "支付成功",
      },
      errors: [],
      warnings: [],
      shouldSkip: false,
    });
  });

  it("leaves absent optional text empty", () => {
    const result = cleanParsedTransaction(
      parsedRow({
        description: "   ",
        paymentMethod: undefined,
        platformTransactionId: "",
        status: undefined,
      }),
    );
    expect(result.data).toMatchObject({
      description: null,
      paymentMethod: null,
      platformTransactionId: null,
      status: null,
    });
    expect(result.shouldSkip).toBe(false);
  });

  it.each([
    ["merchantName", 120],
    ["description", 240],
    ["paymentMethod", 80],
    ["platformTransactionId", 160],
    ["status", 80],
  ] as const)("keeps %s to the %i characters an edit allows", (field, limit) => {
    const atLimit = "a".repeat(limit);
    expect(
      cleanParsedTransaction(parsedRow({ [field]: atLimit })).data[field],
    ).toBe(atLimit);
    expect(
      cleanParsedTransaction(parsedRow({ [field]: `${atLimit}b` })).data[field],
    ).toBe(atLimit);
  });

  it("warns about an empty merchant without skipping the row", () => {
    const result = cleanParsedTransaction(parsedRow({ merchantName: "  " }));
    expect(result.data.merchantName).toBeNull();
    expect(warningCodes(result)).toEqual(["MISSING_MERCHANT"]);
    expect(result.errors).toEqual([]);
    expect(result.shouldSkip).toBe(false);
  });

  it.each([
    ["交易关闭"],
    ["已关闭"],
    ["已撤销"],
    ["等待付款"],
    ["付款失败"],
    ["支付失败"],
    ["订单已取消"],
    ["Transaction closed"],
    ["CLOSED"],
    ["Revoked"],
    ["Awaiting payment"],
    ["Payment failed"],
    ["Order canceled"],
  ])("skips a row whose status is %s by default", (status) => {
    const result = cleanParsedTransaction(parsedRow({ status }));
    expect(result.errors).toEqual([]);
    expect(warningCodes(result)).toEqual(["NON_SETTLED_STATUS"]);
    expect(result.shouldSkip).toBe(true);
  });

  it.each([["交易成功"], ["支付成功"], ["已全额退款"], ["Transaction successful"]])(
    "keeps a row whose status is %s",
    (status) => {
      const result = cleanParsedTransaction(parsedRow({ status }));
      expect(result.warnings).toEqual([]);
      expect(result.shouldSkip).toBe(false);
    },
  );

  it("tells the user in Chinese what is wrong with a row", () => {
    const broken = cleanParsedTransaction({
      rowNumber: 2,
      rawData: {},
      source: "other",
      merchantName: " ",
      status: "交易关闭",
    });
    const unsupported = cleanParsedTransaction(parsedRow({ currency: "JPY" }));
    const zh = (message: string) => localizeServerMessage(message, "zh");

    expect(broken.errors.map((error) => zh(error.message))).toEqual([
      "无法判断交易类型",
      "金额缺失或格式不正确",
      "交易时间缺失或格式不正确",
    ]);
    expect(broken.warnings.map((warning) => zh(warning.message))).toEqual([
      "商户名称为空，建议导入前补充",
      "「交易关闭」默认不导入",
    ]);
    expect(unsupported.errors.map((error) => zh(error.message))).toEqual([
      "仅支持两位小数的币种",
    ]);
  });
});

describe("import item edits", () => {
  const edit = {
    type: "expense",
    amount: " 35.80 ",
    currency: " usd ",
    merchantName: " Mountain Cafe ",
    description: " Latte ",
    categoryId: " cat-coffee ",
    transactionTime: "2026-07-15T12:30:00+08:00",
    paymentMethod: " 零钱 ",
    platformTransactionId: " WX20260715001 ",
    status: " 支付成功 ",
    decision: "import",
  };

  const rejectedFields = (input: Record<string, unknown>) => {
    const result = importItemEditSchema.safeParse({ ...edit, ...input });
    return result.success
      ? []
      : [...new Set(result.error.issues.map((issue) => issue.path.join(".")))];
  };

  it("trims fields, upper-cases the currency and stores the time in UTC", () => {
    expect(importItemEditSchema.parse(edit)).toEqual({
      ...edit,
      amount: "35.80",
      currency: "USD",
      merchantName: "Mountain Cafe",
      description: "Latte",
      categoryId: "cat-coffee",
      transactionTime: "2026-07-15T04:30:00.000Z",
      paymentMethod: "零钱",
      platformTransactionId: "WX20260715001",
      status: "支付成功",
    });
  });

  it("leaves optional text empty when cleared", () => {
    const cleared = {
      merchantName: null,
      description: null,
      categoryId: null,
      paymentMethod: null,
      platformTransactionId: null,
      status: null,
    };
    expect(importItemEditSchema.parse({ ...edit, ...cleared })).toMatchObject(
      cleared,
    );
  });

  it("tells the user in Chinese why an amount or currency is refused", () => {
    const messages = (input: Record<string, unknown>) => {
      const result = importItemEditSchema.safeParse({ ...edit, ...input });
      return result.success
        ? []
        : result.error.issues.map((issue) =>
            localizeServerMessage(issue.message, "zh"),
          );
    };
    expect(messages({ amount: "35.801" })).toEqual(["金额格式不正确"]);
    expect(messages({ currency: "JPY" })).toEqual(["仅支持两位小数的币种"]);
  });

  it.each([["35"], ["35.8"], ["35.80"], ["0.01"]])("accepts the amount %s", (amount) => {
    expect(rejectedFields({ amount })).toEqual([]);
  });

  it.each([["35.801"], ["-35.80"], ["35."], [".50"], ["1,234.50"], ["¥35.80"], ["35.80元"]])(
    "rejects the amount %s",
    (amount) => {
      expect(rejectedFields({ amount })).toEqual(["amount"]);
    },
  );

  it.each([["JPY"], ["US"], ["USDX"], ["U5D"]])("rejects the currency %s", (currency) => {
    expect(rejectedFields({ currency })).toEqual(["currency"]);
  });

  it.each([["2026-07-15T12:30:00"], ["2026-07-15 12:30:00"], ["2026-07-15"]])(
    "rejects the time %s without an offset",
    (transactionTime) => {
      expect(rejectedFields({ transactionTime })).toEqual(["transactionTime"]);
    },
  );

  it.each([
    ["merchantName", 120],
    ["description", 240],
    ["categoryId", 80],
    ["paymentMethod", 80],
    ["platformTransactionId", 160],
    ["status", 80],
  ])("limits %s to %i characters", (field, limit) => {
    expect(rejectedFields({ [field]: "a".repeat(limit) })).toEqual([]);
    expect(rejectedFields({ [field]: "a".repeat(limit + 1) })).toEqual([field]);
  });

  it("accepts only known types and decisions", () => {
    expect(rejectedFields({ type: "refund", decision: "skip" })).toEqual([]);
    expect(rejectedFields({ type: "gift", decision: "delete" })).toEqual([
      "type",
      "decision",
    ]);
  });
});
