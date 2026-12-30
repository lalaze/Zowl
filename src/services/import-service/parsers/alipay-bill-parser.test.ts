import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { cleanParsedTransaction } from "@/services/import-service/cleaner";
import {
  AlipayBillParser,
  resolveBillParser,
} from "@/services/import-service/parsers";
import { parseTabularFile } from "@/services/import-service/tabular-file";
import type { ParsedFile } from "@/services/import-service/types";

const fileOf = (rows: string[][]): ParsedFile => ({
  originalName: "alipay.csv",
  mimeType: "text/csv",
  extension: "csv",
  bytes: Buffer.alloc(0),
  rows,
});

const gb18030Export = () =>
  parseTabularFile({
    originalName: "alipay.csv",
    mimeType: "text/csv",
    extension: "csv",
    bytes: readFileSync(
      path.resolve(
        process.cwd(),
        "src/services/import-service/fixtures/alipay-gb18030.csv",
      ),
    ),
  });

const parser = new AlipayBillParser();

describe("Alipay GB18030 export", () => {
  it("finds the header below the title rows and maps the Chinese columns", () => {
    const file = gb18030Export();

    expect(resolveBillParser(file)).toBeInstanceOf(AlipayBillParser);
    expect(parser.metadata(file)).toEqual({
      headerRowNumber: 3,
      headers: [
        "交易号",
        "商家订单号",
        "交易创建时间",
        "付款时间",
        "类型",
        "交易对方",
        "商品名称",
        "金额（元）",
        "收/支",
        "交易状态",
        "备注",
      ],
      mapping: {
        type: "收/支",
        amount: "金额（元）",
        transactionTime: "付款时间",
        merchantName: "交易对方",
        description: "商品名称",
        platformTransactionId: "交易号",
        status: "交易状态",
      },
    });
  });

  it("reads each payment row with its file row number and skips the record count", async () => {
    const items = await parser.parse(gb18030Export());

    expect(items.map((item) => item.rowNumber)).toEqual([4, 5, 6]);
    expect(items[0]).toEqual({
      rowNumber: 4,
      rawData: {
        交易号: "2026071522001",
        商家订单号: "T-1001",
        交易创建时间: "2026-07-15 12:29:10",
        付款时间: "2026-07-15 12:30:05",
        类型: "即时到账交易",
        交易对方: "山岚咖啡",
        商品名称: "拿铁",
        "金额（元）": "35.80",
        "收/支": "支出",
        交易状态: "交易成功",
        备注: "",
      },
      source: "alipay",
      type: "支出",
      amount: "35.80",
      currency: undefined,
      merchantName: "山岚咖啡",
      description: "拿铁",
      transactionTime: "2026-07-15 12:30:05",
      paymentMethod: undefined,
      platformTransactionId: "2026071522001",
      status: "交易成功",
    });
    expect(items[1]).toMatchObject({
      rowNumber: 5,
      type: "收入",
      amount: "18,500.00",
      merchantName: "银河科技",
      description: "七月工资",
      transactionTime: "2026-07-14 18:20:10",
      platformTransactionId: "2026071422002",
    });
    expect(items[2]).toMatchObject({
      rowNumber: 6,
      type: "支出",
      amount: "99.00",
      transactionTime: "2026-07-13 09:00:00",
      status: "交易关闭",
    });
  });

  it("cleans into expense and income candidates in minor units and UTC", async () => {
    const cleaned = (await parser.parse(gb18030Export())).map(
      cleanParsedTransaction,
    );

    expect(cleaned.map(({ data }) => data.type)).toEqual([
      "expense",
      "income",
      "expense",
    ]);
    expect(cleaned.map(({ data }) => data.amountMinor)).toEqual([
      3580, 1_850_000, 9900,
    ]);
    expect(cleaned.map(({ data }) => data.transactionTime)).toEqual([
      "2026-07-15T04:30:05.000Z",
      "2026-07-14T10:20:10.000Z",
      "2026-07-13T01:00:00.000Z",
    ]);
    expect(cleaned.map(({ errors }) => errors)).toEqual([[], [], []]);
    expect(cleaned.map(({ shouldSkip }) => shouldSkip)).toEqual([
      false,
      false,
      true,
    ]);
  });
});

describe("Alipay detection", () => {
  const dataRow = ["2026-07-15 12:30:00", "35.80", "支出", "Mountain Cafe"];

  it.each([
    [["Alipay transaction ID", "Amount", "Transaction time"]],
    [["支付宝交易号", "金额", "收/支"]],
    [["Alipay transaction ID", "Payment time", "Income/Expense"]],
  ])("accepts %j without naming Alipay elsewhere", (headers) => {
    expect(parser.canParse(fileOf([headers, dataRow]))).toBe(true);
  });

  it("needs an Alipay mention in the first 20 rows when the header is not distinctive", () => {
    const headers = ["交易时间", "金额", "收/支", "交易对方"];
    const filler = Array.from({ length: 18 }, () => dataRow);

    expect(parser.canParse(fileOf([headers, dataRow]))).toBe(false);
    expect(
      parser.canParse(fileOf([headers, ...filler, ["支付宝余额"]])),
    ).toBe(true);
    expect(
      parser.canParse(fileOf([headers, ...filler, dataRow, ["支付宝余额"]])),
    ).toBe(false);
  });

  it("does not read an Alipay mention across neighbouring cells", () => {
    const headers = ["交易时间", "金额", "收/支", "交易对方"];
    expect(
      parser.canParse(
        fileOf([headers, ["2026-07-15 12:30:00", "35.80", "在线支付", "宝宝用品店"]]),
      ),
    ).toBe(false);
  });

  it("does not take a file without transaction headers because it mentions Alipay", () => {
    expect(
      parser.canParse(fileOf([["支付宝"], ["Shop", "Price"], ["A", "1"]])),
    ).toBe(false);
  });

  it("looks for the header in the first 40 rows only", () => {
    const headers = ["支付宝交易号", "交易时间", "金额", "收/支", "交易对方"];
    const preamble = (count: number) =>
      Array.from({ length: count }, (_, index) => [`Note ${index + 1}`]);

    const at40 = fileOf([...preamble(39), headers, dataRow]);
    expect(parser.canParse(at40)).toBe(true);
    expect(parser.metadata(at40).headerRowNumber).toBe(40);

    expect(parser.canParse(fileOf([...preamble(40), headers, dataRow]))).toBe(
      false,
    );
  });

  it("prefers the row that also names the counterparty when two rows look like headers", () => {
    const file = fileOf([
      ["交易时间", "金额"],
      ["交易时间", "金额", "交易对方"],
      ["2026-07-15 12:30:00", "35.80", "Mountain Cafe"],
    ]);
    expect(parser.metadata(file).headerRowNumber).toBe(2);
  });

  it("ranks a row with the income/expense column above one with the counterparty", () => {
    const file = fileOf([
      ["交易时间", "金额", "交易对方"],
      ["交易时间", "金额", "收/支"],
      ["2026-07-15 12:30:00", "35.80", "支出"],
    ]);
    expect(parser.metadata(file).headerRowNumber).toBe(2);
  });

  it("chooses the row that names the most Alipay columns as the header", () => {
    const file = fileOf([
      ["Transaction time", "2026-07-01 00:00:00"],
      ["Alipay transaction ID", "Transaction time", "Amount (CNY)"],
      ["ALI-1", "2026-07-15 12:30:00", "35.80"],
    ]);
    expect(parser.metadata(file).headerRowNumber).toBe(2);
  });
});

describe("Alipay column titles", () => {
  it.each([
    ["收/支", "type"],
    ["Income/Expense", "type"],
    ["收支", "type"],
    ["类型", "type"],
    ["Type", "type"],
    ["金额（元）", "amount"],
    ["Amount (CNY)", "amount"],
    ["金额(元)", "amount"],
    ["Amount(CNY)", "amount"],
    ["订单金额（元）", "amount"],
    ["Order amount (CNY)", "amount"],
    ["金额", "amount"],
    ["Amount", "amount"],
    ["付款时间", "transactionTime"],
    ["Payment time", "transactionTime"],
    ["交易时间", "transactionTime"],
    ["Transaction time", "transactionTime"],
    ["交易创建时间", "transactionTime"],
    ["Transaction creation time", "transactionTime"],
    ["交易对方", "merchantName"],
    ["Counterparty", "merchantName"],
    ["对方名称", "merchantName"],
    ["Counterparty name", "merchantName"],
    ["商家名称", "merchantName"],
    ["Merchant name", "merchantName"],
    ["商品名称", "description"],
    ["Item name", "description"],
    ["商品说明", "description"],
    ["Item description", "description"],
    ["备注", "description"],
    ["Notes", "description"],
    ["付款方式", "paymentMethod"],
    ["Payment method", "paymentMethod"],
    ["支付方式", "paymentMethod"],
    ["收/付款方式", "paymentMethod"],
    ["支付宝交易号", "platformTransactionId"],
    ["Alipay transaction ID", "platformTransactionId"],
    ["交易号", "platformTransactionId"],
    ["Transaction ID", "platformTransactionId"],
    ["交易订单号", "platformTransactionId"],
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
      ["", "Amount", "Transaction creation time"],
      ["1", "35.80", "2026-07-15 12:30:00"],
    ]);

    expect(parser.metadata(file).mapping).toStrictEqual({
      amount: "Amount",
      transactionTime: "Transaction creation time",
    });
    expect((await parser.parse(file))[0]?.rawData).toEqual({
      "Unnamed column_1": "1",
      Amount: "35.80",
      "Transaction creation time": "2026-07-15 12:30:00",
    });
  });
});

describe("Alipay rows", () => {
  const headers = [
    "交易创建时间",
    "付款时间",
    "类型",
    "收/支",
    "金额",
    "交易对方",
    "备注",
    "支付宝交易号",
  ];

  it("prefers the payment time and the income/expense column over their alternatives", async () => {
    const [item] = await parser.parse(
      fileOf([
        headers,
        ["2026-07-15 12:29:00", "2026-07-15 12:30:00", "即时到账交易", "支出", "35.80", "Mountain Cafe", "Latte", "A1"],
      ]),
    );
    expect(item).toMatchObject({
      transactionTime: "2026-07-15 12:30:00",
      type: "支出",
      description: "Latte",
    });
  });

  it("skips blank rows and summary rows but keeps file row numbers", async () => {
    const items = await parser.parse(
      fileOf([
        ["支付宝交易记录明细查询"],
        headers,
        ["2026-07-15 12:29:00", "2026-07-15 12:30:00", "", "支出", "35.80", "Mountain Cafe", "合计", "A1"],
        ["", " ", ""],
        ["共12笔记录"],
        ["  共12笔记录  "],
        ["合计", "35.80"],
        ["", "合计", "35.80"],
        ["导出信息：示例"],
        ["说明：示例"],
        ["说明:示例"],
        ["2026-07-16 08:00:00", "2026-07-16 08:00:00", "", "支出", "6.20", "Metro", "", "A2"],
      ]),
    );

    expect(items.map((item) => [item.rowNumber, item.platformTransactionId])).toEqual([
      [3, "A1"],
      [12, "A2"],
    ]);
  });

  it("skips the separator and totals that close a legacy export", async () => {
    const items = await parser.parse(
      fileOf([
        ["支付宝交易记录明细查询"],
        ["---------------------------------交易记录明细列表------------------------------------"],
        headers,
        ["2026-07-15 12:29:00", "2026-07-15 12:30:00", "", "支出", "35.80", "Mountain Cafe", "", "A1"],
        ["------------------------------------------------------------------------------------"],
        ["共1笔记录"],
        ["已收入:0笔", "0.00元"],
        ["待收入：0笔", "0.00元"],
        ["已支出:12笔", "35.80元"],
        ["待支出:0笔", "0.00元"],
        ["导出时间:[2026-07-16 09:00:00]    用户:example"],
      ]),
    );

    expect(items.map((item) => [item.rowNumber, item.platformTransactionId])).toEqual([
      [4, "A1"],
    ]);
  });

  it("keeps rows that only start like a footer line", async () => {
    const items = await parser.parse(
      fileOf([
        headers,
        ["--", "2026-07-15 12:30:00", "", "支出", "35.80", "Shop", "", "A1"],
        ["---", "2026-07-15 12:30:30", "", "支出", "12.00", "Shop", "", "A4"],
        ["-", "-", "-", "支出", "9.90", "Shop", "", "A5"],
        ["已收入", "2026-07-15 12:31:00", "", "收入", "1.00", "Shop", "", "A2"],
        ["导出时间", "2026-07-15 12:32:00", "", "支出", "2.00", "Shop", "", "A3"],
      ]),
    );

    expect(items.map((item) => item.platformTransactionId)).toEqual([
      "A1",
      "A4",
      "A5",
      "A2",
      "A3",
    ]);
  });

  it("falls back to the next time column when the payment time is blank", async () => {
    const timeHeaders = ["付款时间", "交易时间", "交易创建时间", "金额", "支付宝交易号"];
    const items = await parser.parse(
      fileOf([
        timeHeaders,
        ["", "2026-07-15 12:30:00", "2026-07-15 12:29:00", "35.80", "A1"],
        [" ", "", "2026-07-15 12:29:00", "35.80", "A2"],
        ["2026-07-15 12:31:00", "2026-07-15 12:30:00", "2026-07-15 12:29:00", "35.80", "A3"],
      ]),
    );

    expect(items.map((item) => item.transactionTime)).toEqual([
      "2026-07-15 12:30:00",
      "2026-07-15 12:29:00",
      "2026-07-15 12:31:00",
    ]);
  });

  it("reads blank cells as missing values", async () => {
    const [item] = await parser.parse(
      fileOf([headers, ["", " ", "", "支出", "35.80", "  ", "", "A1"]]),
    );
    expect(item).toMatchObject({
      transactionTime: undefined,
      merchantName: undefined,
      description: undefined,
    });
  });
});
