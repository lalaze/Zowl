import { describe, expect, it } from "vitest";

import {
  GenericCsvBillParser,
  resolveBillParser,
} from "@/services/import-service/parsers";
import type { ParsedFile } from "@/services/import-service/types";

const fileOf = (
  rows: string[][],
  extension: "csv" | "xlsx" = "csv",
): ParsedFile => ({
  originalName: `bill.${extension}`,
  mimeType: "text/csv",
  extension,
  bytes: Buffer.alloc(0),
  rows,
});

describe("generic statement columns", () => {
  it("maps plain English column names to every ledger field", async () => {
    const file = fileOf([
      ["My bank export"],
      [
        "Date",
        "Type",
        "Amount",
        "Currency",
        "Merchant",
        "Memo",
        "Account",
        "ID",
        "Status",
      ],
      [
        "2026-07-15 12:30:00",
        "expense",
        "35.80",
        "USD",
        "Coffee Shop",
        "Latte",
        "Visa",
        "TX-1",
        "posted",
      ],
    ]);
    const parser = new GenericCsvBillParser();

    expect(resolveBillParser(file)).toBeInstanceOf(GenericCsvBillParser);
    expect(parser.metadata(file)).toEqual({
      headerRowNumber: 2,
      headers: [
        "Date",
        "Type",
        "Amount",
        "Currency",
        "Merchant",
        "Memo",
        "Account",
        "ID",
        "Status",
      ],
      mapping: {
        transactionTime: "Date",
        type: "Type",
        amount: "Amount",
        currency: "Currency",
        merchantName: "Merchant",
        description: "Memo",
        paymentMethod: "Account",
        platformTransactionId: "ID",
        status: "Status",
      },
    });
    expect(await parser.parse(file)).toEqual([
      {
        rowNumber: 3,
        rawData: {
          Date: "2026-07-15 12:30:00",
          Type: "expense",
          Amount: "35.80",
          Currency: "USD",
          Merchant: "Coffee Shop",
          Memo: "Latte",
          Account: "Visa",
          ID: "TX-1",
          Status: "posted",
        },
        source: "other",
        type: "expense",
        amount: "35.80",
        currency: "USD",
        merchantName: "Coffee Shop",
        description: "Latte",
        transactionTime: "2026-07-15 12:30:00",
        paymentMethod: "Visa",
        platformTransactionId: "TX-1",
        status: "posted",
      },
    ]);
  });

  it.each([
    ["收/支", "type"],
    ["Income/Expense", "type"],
    ["收支", "type"],
    ["交易类型", "type"],
    ["Transaction type", "type"],
    ["类型", "type"],
    ["Type", "type"],
    ["金额（元）", "amount"],
    ["Amount (CNY)", "amount"],
    ["Amount CNY", "amount"],
    ["金额(元)", "amount"],
    ["Amount(CNY)", "amount"],
    ["金额 (元)", "amount"],
    ["Order amount（CNY）", "amount"],
    ["金额", "amount"],
    ["Amount", "amount"],
    ["交易金额", "amount"],
    ["Transaction amount", "amount"],
    ["订单金额（元）", "amount"],
    ["Order amount (CNY)", "amount"],
    ["交易时间", "transactionTime"],
    ["Transaction Time", "transactionTime"],
    ["TransactionTime", "transactionTime"],
    ["付款时间", "transactionTime"],
    ["Payment time", "transactionTime"],
    ["交易创建时间", "transactionTime"],
    ["Transaction creation time", "transactionTime"],
    ["创建时间", "transactionTime"],
    ["Creation time", "transactionTime"],
    ["time", "transactionTime"],
    ["date", "transactionTime"],
    ["DateTime", "transactionTime"],
    ["交易对方", "merchantName"],
    ["Counterparty", "merchantName"],
    ["对方名称", "merchantName"],
    ["Counterparty name", "merchantName"],
    ["商家名称", "merchantName"],
    ["Merchant name", "merchantName"],
    ["商户名称", "merchantName"],
    ["merchant", "merchantName"],
    ["Payee", "merchantName"],
    ["商品名称", "description"],
    ["Item name", "description"],
    ["商品", "description"],
    ["Item", "description"],
    ["商品说明", "description"],
    ["Item description", "description"],
    ["交易说明", "description"],
    ["Transaction description", "description"],
    ["备注", "description"],
    ["Notes", "description"],
    ["description", "description"],
    ["memo", "description"],
    ["付款方式", "paymentMethod"],
    ["Payment method", "paymentMethod"],
    ["支付方式", "paymentMethod"],
    ["account", "paymentMethod"],
    ["支付宝交易号", "platformTransactionId"],
    ["Alipay transaction ID", "platformTransactionId"],
    ["交易号", "platformTransactionId"],
    ["Transaction ID", "platformTransactionId"],
    ["交易单号", "platformTransactionId"],
    ["Transaction number", "platformTransactionId"],
    ["id", "platformTransactionId"],
    ["交易状态", "status"],
    ["Transaction status", "status"],
    ["当前状态", "status"],
    ["Current status", "status"],
    ["状态", "status"],
    ["Status", "status"],
    ["币种", "currency"],
    ["Currency", "currency"],
  ])("reads a %s column as %s", (header, field) => {
    const file = fileOf([
      [header, "Other"],
      ["value", "x"],
    ]);
    expect(new GenericCsvBillParser().metadata(file).mapping).toEqual({
      [field]: header,
    });
  });

  it("never maps a field to an unlabeled index column", () => {
    const file = fileOf([
      ["", "Date", "Amount", "Merchant"],
      ["0", "2026-07-15 12:30:00", "35.80", "Coffee Shop"],
    ]);
    expect(new GenericCsvBillParser().metadata(file).mapping).toStrictEqual({
      transactionTime: "Date",
      amount: "Amount",
      merchantName: "Merchant",
    });
  });

  it("matches column names regardless of case, spacing and width", () => {
    const file = fileOf([
      ["ＡＭＯＵＮＴ", "Transaction  time", "Merchant\tName"],
      ["1", "2", "3"],
    ]);
    expect(new GenericCsvBillParser().metadata(file).mapping).toEqual({
      amount: "ＡＭＯＵＮＴ",
      transactionTime: "Transaction  time",
      merchantName: "Merchant\tName",
    });
  });

  it("names unlabeled columns by position and pads short rows", async () => {
    const [item] = await new GenericCsvBillParser().parse(
      fileOf([
        ["time", "amount", "", "merchant"],
        [" 2026-07-15 12:30:00 ", "35.80", "extra"],
      ]),
    );
    expect(item?.rawData).toEqual({
      time: "2026-07-15 12:30:00",
      amount: "35.80",
      "Unnamed column_3": "extra",
      merchant: "",
    });
    expect(item?.merchantName).toBeUndefined();
  });

  it("reads columns whose headers are padded with spaces", async () => {
    const file = fileOf([
      [" Amount ", "Time  "],
      ["35.80", "2026-07-15 12:30:00"],
    ]);
    const parser = new GenericCsvBillParser();

    expect(parser.metadata(file).mapping).toEqual({
      amount: "Amount",
      transactionTime: "Time",
    });
    expect((await parser.parse(file))[0]).toMatchObject({
      amount: "35.80",
      transactionTime: "2026-07-15 12:30:00",
    });
  });
});

describe("generic header detection", () => {
  it("prefers the row holding the columns the user mapped", () => {
    const file = fileOf([
      ["Amount", "Status"],
      ["When", "Value", "Who"],
      ["2026-07-15 12:30:00", "12.30", "Coffee Shop"],
    ]);

    expect(new GenericCsvBillParser().metadata(file).headerRowNumber).toBe(1);
    expect(
      new GenericCsvBillParser({ amount: "Value", merchantName: "Who" }).metadata(
        file,
      ).headerRowNumber,
    ).toBe(2);
  });

  it("uses the first header when the export repeats it further down", async () => {
    const header = ["Time", "Amount", "Merchant"];
    const items = await new GenericCsvBillParser().parse(
      fileOf([
        header,
        ["2026-07-15 12:30:00", "35.80", "Coffee Shop"],
        header,
        ["2026-07-16 08:00:00", "6.20", "Metro"],
      ]),
    );
    const rowOf = (merchant: string) =>
      items.find((item) => item.merchantName === merchant)?.rowNumber;
    expect([rowOf("Coffee Shop"), rowOf("Metro")]).toEqual([2, 4]);
  });

  it("keeps a recognised header on the first row when data rows are wider", () => {
    const file = fileOf([
      ["Time", "Amount"],
      ["2026-07-15 12:30:00", "35.80", "extra", "columns"],
    ]);
    expect(new GenericCsvBillParser().metadata(file).headerRowNumber).toBe(1);
  });

  it("falls back to the widest of the first 40 rows when no column is recognised", () => {
    const parser = new GenericCsvBillParser();
    const file = fileOf([
      ["Statement"],
      ["When", "Value"],
      ["Day", "Price", "Shop"],
      ["Day", "Price", "Shop"],
      ["2026-07-15", "12.30", "Coffee Shop"],
    ]);
    expect(parser.canParse(file)).toBe(true);
    expect(parser.metadata(file).headerRowNumber).toBe(3);

    const notes = Array.from({ length: 40 }, (_, index) => [`Note ${index + 1}`]);
    expect(
      parser.canParse(fileOf([...notes, ["Day", "Price", "Shop"]])),
    ).toBe(false);
  });

  it("does not count blank cells towards the widest row", () => {
    const parser = new GenericCsvBillParser();
    const file = fileOf([
      ["Statement", "", " ", ""],
      ["Day", "Price", "Shop"],
    ]);
    expect(parser.metadata(file).headerRowNumber).toBe(2);
    expect(parser.canParse(fileOf([["Statement", "", " "], ["Note", ""]]))).toBe(
      false,
    );
  });

  it("reads both CSV and XLSX statements", () => {
    const rows = [["When", "Value"], ["2026-07-15 12:30:00", "12.30"]];
    const parser = new GenericCsvBillParser();
    expect(parser.canParse(fileOf(rows, "csv"))).toBe(true);
    expect(parser.canParse(fileOf(rows, "xlsx"))).toBe(true);
  });

  it("skips blank and summary rows but keeps file row numbers", async () => {
    const items = await new GenericCsvBillParser().parse(
      fileOf([
        ["Time", "Amount"],
        ["2026-07-15 12:30:00", "35.80"],
        ["", " "],
        ["合计", "35.80"],
        ["2026-07-16 08:00:00", "6.20"],
      ]),
    );
    expect(items.map((item) => [item.rowNumber, item.amount])).toEqual([
      [2, "35.80"],
      [5, "6.20"],
    ]);
  });

  it("reads nothing for a mapped column the file does not have", async () => {
    const file = fileOf([
      ["Time", "Paid"],
      ["2026-07-15 12:30:00", "12.30"],
    ]);
    const [item] = await new GenericCsvBillParser({ amount: "Total" }).parse(file);
    expect(item?.amount).toBeUndefined();
    expect(item?.transactionTime).toBe("2026-07-15 12:30:00");
  });

  it("lets the user's mapping win over the detected one", async () => {
    const file = fileOf([
      ["Amount", "Paid", "Shop"],
      ["1.00", "12.30", "Coffee Shop"],
    ]);
    const parser = resolveBillParser(file, { amount: "Paid" });

    expect(parser.metadata(file).mapping).toEqual({ amount: "Paid" });
    expect((await parser.parse(file))[0]?.amount).toBe("12.30");
  });

  it("rejects a file with no recognisable header", () => {
    expect(() =>
      resolveBillParser(fileOf([["just one column"], ["1"], ["2"]])),
    ).toThrow(new Error("NO_SUPPORTED_HEADER"));
  });
});
