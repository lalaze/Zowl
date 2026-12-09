import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { cleanParsedTransaction } from "@/services/import-service/cleaner";
import {
  resolveBillParser,
  WechatBillParser,
} from "@/services/import-service/parsers";
import { parseTabularFile } from "@/services/import-service/tabular-file";
import type { ParsedFile } from "@/services/import-service/types";

const fileOf = (rows: string[][]): ParsedFile => ({
  originalName: "wechat.csv",
  mimeType: "text/csv",
  extension: "csv",
  bytes: Buffer.alloc(0),
  rows,
});

const bomExport = () =>
  parseTabularFile({
    originalName: "wechat.csv",
    mimeType: "text/csv",
    extension: "csv",
    bytes: readFileSync(
      path.resolve(
        process.cwd(),
        "src/services/import-service/fixtures/wechat-utf8-bom.csv",
      ),
    ),
  });

const parser = new WechatBillParser();

describe("WeChat Pay export with its statement preamble", () => {
  it("finds the header below the 16 preamble rows and maps the columns", () => {
    const file = bomExport();

    expect(resolveBillParser(file)).toBeInstanceOf(WechatBillParser);
    expect(parser.metadata(file)).toEqual({
      headerRowNumber: 17,
      headers: [
        "交易时间",
        "交易类型",
        "交易对方",
        "商品",
        "收/支",
        "金额(元)",
        "支付方式",
        "当前状态",
        "交易单号",
        "商户单号",
        "备注",
      ],
      mapping: {
        type: "收/支",
        amount: "金额(元)",
        transactionTime: "交易时间",
        merchantName: "交易对方",
        description: "商品",
        paymentMethod: "支付方式",
        platformTransactionId: "交易单号",
        status: "当前状态",
      },
    });
  });

  it("reads each row with tab padding removed", async () => {
    const items = await parser.parse(bomExport());

    expect(items.map((item) => item.rowNumber)).toEqual([18, 19, 20]);
    expect(items[0]).toEqual({
      rowNumber: 18,
      rawData: {
        交易时间: "2026-07-15 08:12:00",
        交易类型: "商户消费",
        交易对方: "示例地铁",
        商品: "乘车码",
        "收/支": "支出",
        "金额(元)": "¥6.20",
        支付方式: "零钱",
        当前状态: "支付成功",
        交易单号: "WX20260715001",
        商户单号: "M001",
        备注: "/",
      },
      source: "wechat",
      type: "支出",
      amount: "¥6.20",
      currency: undefined,
      merchantName: "示例地铁",
      description: "乘车码",
      transactionTime: "2026-07-15 08:12:00",
      paymentMethod: "零钱",
      platformTransactionId: "WX20260715001",
      status: "支付成功",
    });
  });

  it("cleans a refund and two payments in minor units and UTC", async () => {
    const cleaned = (await parser.parse(bomExport())).map(cleanParsedTransaction);

    expect(cleaned.map(({ data }) => [data.type, data.amountMinor, data.transactionTime])).toEqual([
      ["expense", 620, "2026-07-15T00:12:00.000Z"],
      ["refund", 4890, "2026-07-14T12:40:00.000Z"],
      ["expense", 2000, "2026-07-13T11:05:00.000Z"],
    ]);
    expect(cleaned.every(({ shouldSkip }) => !shouldSkip)).toBe(true);
  });
});

describe("WeChat detection", () => {
  const dataRow = ["2026-07-15 08:12:00", "¥6.20", "支付成功", "零钱"];

  it.each([
    [["交易单号", "金额(元)", "交易时间"]],
    [["Transaction number", "Amount(CNY)", "Current status"]],
    [["Transaction number", "Amount(CNY)", "Transaction time"]],
    [["交易单号", "交易时间", "当前状态"]],
  ])("accepts %j without naming WeChat Pay elsewhere", (headers) => {
    expect(parser.canParse(fileOf([headers, dataRow]))).toBe(true);
  });

  it.each([["微信支付账单明细"], ["微信账单"]])(
    "accepts a less distinctive header when the file says %s",
    (title) => {
      const headers = ["交易时间", "金额(元)", "当前状态", "支付方式"];
      expect(parser.canParse(fileOf([headers, dataRow]))).toBe(false);
      expect(parser.canParse(fileOf([[title], headers, dataRow]))).toBe(true);
    },
  );

  it("only counts a WeChat mention in the first 20 rows", () => {
    const headers = ["交易时间", "金额(元)", "当前状态", "支付方式"];
    const filler = Array.from({ length: 18 }, () => dataRow);

    expect(
      parser.canParse(fileOf([headers, ...filler, ["微信支付"]])),
    ).toBe(true);
    expect(
      parser.canParse(fileOf([headers, ...filler, dataRow, ["微信支付"]])),
    ).toBe(false);
  });

  it("does not read a WeChat Pay mention across neighbouring cells", () => {
    const headers = ["交易时间", "金额(元)", "支付方式", "当前状态"];
    expect(
      parser.canParse(
        fileOf([headers, ["2026-07-15 08:12:00", "¥6.20", "微信", "支付成功"]]),
      ),
    ).toBe(false);
  });

  it("does not take a file without transaction headers because it mentions WeChat Pay", () => {
    expect(
      parser.canParse(fileOf([["微信支付"], ["Shop", "Price"], ["A", "1"]])),
    ).toBe(false);
  });

  it("does not take an Alipay export", () => {
    expect(
      parser.canParse(
        fileOf([
          ["支付宝交易号", "交易创建时间", "交易对方", "金额（元）", "收/支", "交易状态"],
          ["A1", "2026-07-15 12:30:00", "Mountain Cafe", "35.80", "支出", "交易成功"],
        ]),
      ),
    ).toBe(false);
  });
});

describe("WeChat column titles", () => {
  it.each([
    ["收/支", "type"],
    ["Income/Expense", "type"],
    ["收支", "type"],
    ["交易类型", "type"],
    ["Transaction type", "type"],
    ["金额(元)", "amount"],
    ["Amount(CNY)", "amount"],
    ["金额（元）", "amount"],
    ["Amount (CNY)", "amount"],
    ["金额", "amount"],
    ["Amount", "amount"],
    ["交易时间", "transactionTime"],
    ["Transaction time", "transactionTime"],
    ["交易对方", "merchantName"],
    ["Counterparty", "merchantName"],
    ["商户名称", "merchantName"],
    ["Merchant name", "merchantName"],
    ["对方名称", "merchantName"],
    ["Counterparty name", "merchantName"],
    ["商品", "description"],
    ["Item", "description"],
    ["商品名称", "description"],
    ["Item name", "description"],
    ["备注", "description"],
    ["Notes", "description"],
    ["支付方式", "paymentMethod"],
    ["Payment method", "paymentMethod"],
    ["付款方式", "paymentMethod"],
    ["交易单号", "platformTransactionId"],
    ["Transaction number", "platformTransactionId"],
    ["交易号", "platformTransactionId"],
    ["Transaction ID", "platformTransactionId"],
    ["当前状态", "status"],
    ["Current status", "status"],
    ["交易状态", "status"],
    ["Transaction status", "status"],
    ["状态", "status"],
    ["Status", "status"],
    ["币种", "currency"],
    ["Currency", "currency"],
  ] as const)("reads a %s column as %s", async (title, field) => {
    const other = field === "amount" ? "Transaction time" : "Amount";
    const file = fileOf([
      [other, title],
      ["x", "value"],
    ]);

    expect(parser.metadata(file).mapping[field]).toBe(title);
    expect((await parser.parse(file))[0]?.[field]).toBe("value");
  });

  it("never maps a field to an unlabeled column", async () => {
    const file = fileOf([
      ["", "Amount", "Transaction time"],
      ["1", "¥6.20", "2026-07-15 08:12:00"],
    ]);

    expect(parser.metadata(file).mapping).toStrictEqual({
      amount: "Amount",
      transactionTime: "Transaction time",
    });
    expect((await parser.parse(file))[0]?.rawData).toEqual({
      "Unnamed column_1": "1",
      Amount: "¥6.20",
      "Transaction time": "2026-07-15 08:12:00",
    });
  });
});

describe("WeChat header row", () => {
  it("prefers the row that also names the payment method when two rows look like headers", () => {
    const file = fileOf([
      ["交易时间", "金额(元)"],
      ["交易时间", "金额(元)", "支付方式"],
      ["2026-07-15 08:12:00", "¥6.20", "零钱"],
    ]);
    expect(parser.metadata(file).headerRowNumber).toBe(2);
  });

  it("counts an English payment method column when ranking header rows", () => {
    const file = fileOf([
      ["Transaction time", "Amount(CNY)"],
      ["Transaction time", "Amount(CNY)", "Payment method"],
      ["2026-07-15 08:12:00", "¥6.20", "Change"],
    ]);
    expect(parser.metadata(file).headerRowNumber).toBe(2);
  });
});

describe("WeChat rows", () => {
  it("prefers the income/expense and item columns over their alternatives", async () => {
    const [item] = await parser.parse(
      fileOf([
        ["交易时间", "交易类型", "收/支", "金额", "商户名称", "商品名称", "备注", "交易单号", "交易状态"],
        ["2026-07-15 08:12:00", "商户消费", "支出", "6.20", "Metro", "Ride", "Commute", "W1", "支付成功"],
      ]),
    );
    expect(item).toMatchObject({
      type: "支出",
      amount: "6.20",
      merchantName: "Metro",
      description: "Ride",
      platformTransactionId: "W1",
      status: "支付成功",
    });
  });
});
