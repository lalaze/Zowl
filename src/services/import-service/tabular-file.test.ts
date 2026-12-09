import { readFileSync } from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { describe, expect, it } from "vitest";
import { utils, write, type WorkSheet } from "xlsx";

import { localizeServerMessage } from "@/lib/i18n/server-messages";
import {
  MAX_IMPORT_ROWS,
  parseTabularFile,
  TabularFileError,
} from "@/services/import-service/tabular-file";

const MIB = 1024 * 1024;

const fixture = (name: string) =>
  readFileSync(
    path.resolve(process.cwd(), "src/services/import-service/fixtures", name),
  );

function readCsv(bytes: Buffer) {
  return parseTabularFile({
    originalName: "bill.csv",
    mimeType: "text/csv",
    extension: "csv",
    bytes,
  });
}

function readXlsx(bytes: Buffer) {
  return parseTabularFile({
    originalName: "bill.xlsx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    extension: "xlsx",
    bytes,
  });
}

function workbookBytes(...sheets: WorkSheet[]) {
  const workbook = utils.book_new();
  sheets.forEach((sheet, index) =>
    utils.book_append_sheet(workbook, sheet, `Sheet${index + 1}`),
  );
  return Buffer.from(write(workbook, { type: "buffer", bookType: "xlsx" }));
}

/** A two-cell worksheet whose declared used range is `range`. */
function sheetWithRange(range: string) {
  const sheet = utils.aoa_to_sheet([["amount"], ["1.00"]], { dense: true });
  const rowCount = utils.decode_range(range).e.r + 1;
  // Empty rows let SheetJS write a large range without visiting every cell.
  sheet["!data"] = Array.from(
    { length: rowCount },
    (_, row) => sheet["!data"]?.[row] ?? [],
  );
  sheet["!ref"] = range;
  return workbookBytes(sheet);
}

function failure(read: () => unknown) {
  try {
    read();
  } catch (error) {
    expect(error).toBeInstanceOf(TabularFileError);
    return error as TabularFileError;
  }
  throw new Error("expected the file to be rejected");
}

const zipEnd = (bytes: Buffer) =>
  bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));

function centralDirectoryEntries(bytes: Buffer) {
  const offsets: number[] = [];
  const signature = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  for (
    let offset = bytes.indexOf(signature);
    offset >= 0;
    offset = bytes.indexOf(signature, offset + 1)
  ) {
    offsets.push(offset);
  }
  return offsets;
}

/** Rewrites the uncompressed size every central directory entry declares. */
function declareUncompressedSizes(bytes: Buffer, sizes: number[]) {
  const copy = Buffer.from(bytes);
  centralDirectoryEntries(copy).forEach((offset, index) =>
    copy.writeUInt32LE(sizes[index] ?? 0, offset + 24),
  );
  return copy;
}

/** A well-formed ZIP archive holding one stored text file and no workbook. */
function zipWithTextFile() {
  const name = Buffer.from("notes.txt");
  const data = Buffer.from("not a workbook");
  const crc = zlib.crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + data.length, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}

const csvLines = (count: number) =>
  Buffer.from(
    ["amount", ...Array.from({ length: count - 1 }, () => "1.00")].join("\n"),
  );

describe("CSV decoding", () => {
  const text = "交易时间,金额\n2026-07-15 12:30:00,35.80";
  const rows = [
    ["交易时间", "金额"],
    ["2026-07-15 12:30:00", "35.80"],
  ];

  it("reads UTF-8 with and without a byte order mark", () => {
    expect(readCsv(Buffer.from(text)).rows).toEqual(rows);
    expect(
      readCsv(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]))
        .rows,
    ).toEqual(rows);
  });

  it("reads UTF-16LE marked by its byte order mark", () => {
    const bytes = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from(text, "utf16le"),
    ]);
    expect(readCsv(bytes).rows).toEqual(rows);
  });

  it("rejects a UTF-16LE file that is cut off mid-character", () => {
    const bytes = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from(text, "utf16le"),
      Buffer.from([0x41]),
    ]);
    expect(failure(() => readCsv(bytes)).code).toBe("UNSUPPORTED_ENCODING");
  });

  it("falls back to GB18030 for Chinese exports that are not UTF-8", () => {
    const file = readCsv(fixture("alipay-gb18030.csv"));

    expect(file.rows[0]).toEqual(["支付宝交易记录明细查询"]);
    expect(file.rows[2]?.slice(0, 4)).toEqual([
      "交易号",
      "商家订单号",
      "交易创建时间",
      "付款时间",
    ]);
  });

  it("rejects bytes that are neither UTF-8 nor GB18030", () => {
    const error = failure(() => readCsv(Buffer.from([0x61, 0x2c, 0x62, 0x0a, 0x31, 0xff])));
    expect(error.code).toBe("UNSUPPORTED_ENCODING");
    expect(error.name).toBe("TabularFileError");
  });

  it("keeps the input file details next to the rows", () => {
    const bytes = Buffer.from(text);
    expect(readCsv(bytes)).toEqual({
      originalName: "bill.csv",
      mimeType: "text/csv",
      extension: "csv",
      bytes,
      rows,
    });
  });
});

describe("CSV rows", () => {
  it("keeps blank lines so row positions match the file", () => {
    expect(readCsv(Buffer.from("a,b\n\n1,2")).rows).toEqual([
      ["a", "b"],
      [""],
      ["1", "2"],
    ]);
  });

  it("reads a single-column file whose delimiter cannot be detected", () => {
    expect(readCsv(Buffer.from("amount\n1.00\n2.00")).rows).toEqual([
      ["amount"],
      ["1.00"],
      ["2.00"],
    ]);
  });

  it("names the file row whose quoted field never closes", () => {
    const error = failure(() =>
      readCsv(Buffer.from('time,amount\n2026-07-15,"35.80\n2026-07-16,1.00')),
    );

    expect(error.code).toBe("INVALID_CSV");
    expect(localizeServerMessage(error.message, "zh")).toBe(
      "CSV 第 2 行格式不正确",
    );
  });

  it(`accepts up to ${MAX_IMPORT_ROWS} rows plus 50 header and summary rows`, () => {
    expect(MAX_IMPORT_ROWS).toBe(10_000);
    expect(readCsv(csvLines(10_050)).rows).toHaveLength(10_050);

    const error = failure(() => readCsv(csvLines(10_051)));
    expect(error.code).toBe("TOO_MANY_ROWS");
    expect(localizeServerMessage(error.message, "zh")).toBe(
      "单次最多导入 10,000 行",
    );
  });
});

describe("XLSX worksheets", () => {
  it("reads the first worksheet as displayed text, filling gaps with empty cells", () => {
    const first = utils.aoa_to_sheet([
      ["交易时间", "金额", "备注"],
      ["2026-07-15 12:30:00", 35.8, "午餐"],
      [],
      ["2026-07-16 08:00:00", null, "地铁"],
    ]);
    first.B2!.z = "0.00";
    const second = utils.aoa_to_sheet([["ignored"]]);

    expect(readXlsx(workbookBytes(first, second)).rows).toEqual([
      ["交易时间", "金额", "备注"],
      ["2026-07-15 12:30:00", "35.80", "午餐"],
      [],
      ["2026-07-16 08:00:00", "", "地铁"],
    ]);
  });

  it("reads an empty first worksheet as no rows", () => {
    expect(readXlsx(workbookBytes(utils.aoa_to_sheet([]))).rows).toEqual([]);
  });

  it("accepts a used range of 10,050 rows and rejects 10,051", () => {
    expect(readXlsx(sheetWithRange("A1:A10050")).rows).toHaveLength(10_050);
    expect(failure(() => readXlsx(sheetWithRange("A1:A10051"))).code).toBe(
      "XLSX_SHEET_LIMIT",
    );
  });

  it("accepts 200 columns and rejects 201", () => {
    expect(readXlsx(sheetWithRange("A1:GR2")).rows[0]).toHaveLength(200);
    expect(failure(() => readXlsx(sheetWithRange("A1:GS2"))).code).toBe(
      "XLSX_SHEET_LIMIT",
    );
  });

  it("rejects a used range of more than two million cells", () => {
    expect(readXlsx(sheetWithRange("A1:GR10000")).rows).toHaveLength(10_000);
    expect(failure(() => readXlsx(sheetWithRange("A1:GR10001"))).code).toBe(
      "XLSX_SHEET_LIMIT",
    );
  });
});

describe("XLSX archive checks", () => {
  const valid = workbookBytes(utils.aoa_to_sheet([["amount"], ["1.00"]]));

  it("rejects files without a complete ZIP end record", () => {
    const end = zipEnd(valid);
    expect(failure(() => readXlsx(Buffer.from("amount\n1.00"))).code).toBe(
      "INVALID_XLSX",
    );
    expect(failure(() => readXlsx(valid.subarray(0, end + 21))).code).toBe(
      "INVALID_XLSX",
    );
    expect(readXlsx(valid.subarray(0, end + 22)).rows).toEqual([
      ["amount"],
      ["1.00"],
    ]);
  });

  it("rejects ZIP64 archives", () => {
    const manyEntries = Buffer.from(valid);
    manyEntries.writeUInt16LE(0xffff, zipEnd(valid) + 10);
    expect(failure(() => readXlsx(manyEntries)).code).toBe("XLSX_TOO_COMPLEX");

    const farDirectory = Buffer.from(valid);
    farDirectory.writeUInt32LE(0xffffffff, zipEnd(valid) + 16);
    expect(failure(() => readXlsx(farDirectory)).code).toBe("XLSX_TOO_COMPLEX");

    const hugeEntry = declareUncompressedSizes(valid, [0xffffffff]);
    expect(failure(() => readXlsx(hugeEntry)).code).toBe("XLSX_TOO_COMPLEX");
  });

  it("rejects more than 5,000 file entries", () => {
    const tooMany = Buffer.from(valid);
    tooMany.writeUInt16LE(5_001, zipEnd(valid) + 10);
    expect(failure(() => readXlsx(tooMany)).code).toBe("XLSX_EXPANSION_LIMIT");

    // 5,000 passes the count check; the directory then runs out of entries.
    const atLimit = Buffer.from(valid);
    atLimit.writeUInt16LE(5_000, zipEnd(valid) + 10);
    expect(failure(() => readXlsx(atLimit)).code).toBe("INVALID_XLSX");
  });

  it("rejects a central directory that is truncated or mislabeled", () => {
    const [firstEntry] = centralDirectoryEntries(valid);
    const mislabeled = Buffer.from(valid);
    mislabeled.writeUInt32LE(0, firstEntry!);
    expect(failure(() => readXlsx(mislabeled)).code).toBe("INVALID_XLSX");

    const pastEnd = Buffer.from(valid);
    pastEnd.writeUInt32LE(valid.length - 2, zipEnd(valid) + 16);
    expect(failure(() => readXlsx(pastEnd)).code).toBe("INVALID_XLSX");
  });

  it("limits the declared uncompressed size of one entry to 80 MiB", () => {
    const over = declareUncompressedSizes(valid, [80 * MIB + 1]);
    const error = failure(() => readXlsx(over));
    expect(error.code).toBe("XLSX_EXPANSION_LIMIT");
    expect(localizeServerMessage(error.message, "zh")).toBe(
      "XLSX 解压后的内容超过安全限制",
    );

    const atLimit = declareUncompressedSizes(valid, [80 * MIB]);
    expect(failure(() => readXlsx(atLimit)).code).not.toBe(
      "XLSX_EXPANSION_LIMIT",
    );
  });

  it("limits the declared uncompressed size of all entries to 80 MiB", () => {
    const over = declareUncompressedSizes(valid, [40 * MIB, 40 * MIB + 1]);
    expect(failure(() => readXlsx(over)).code).toBe("XLSX_EXPANSION_LIMIT");

    const atLimit = declareUncompressedSizes(valid, [40 * MIB, 40 * MIB]);
    expect(failure(() => readXlsx(atLimit)).code).not.toBe(
      "XLSX_EXPANSION_LIMIT",
    );
  });

  it("rejects a ZIP archive that holds no workbook", () => {
    expect(failure(() => readXlsx(zipWithTextFile())).code).toBe(
      "INVALID_XLSX",
    );
  });
});
