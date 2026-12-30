import { readFileSync } from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { describe, expect, it } from "vitest";
import { CFB, utils, write, type CellObject, type WorkSheet } from "xlsx";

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

const zh = (error: TabularFileError) => localizeServerMessage(error.message, "zh");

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

function declareUncompressedSizes(bytes: Buffer, sizes: number[]) {
  const copy = Buffer.from(bytes);
  centralDirectoryEntries(copy).forEach((offset, index) =>
    copy.writeUInt32LE(sizes[index] ?? 0, offset + 24),
  );
  return copy;
}

function withDirectoryExtras(bytes: Buffer) {
  const end = zipEnd(bytes);
  const start = bytes.readUInt32LE(end + 16);
  const entries = centralDirectoryEntries(bytes).map((offset) => {
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const extraEnd = offset + 46 + nameLength + extraLength;
    const extra = Buffer.from([0xfe, 0xca, 0x04, 0x00, 1, 2, 3, 4]);
    const comment = Buffer.from("note");
    const header = Buffer.from(bytes.subarray(offset, offset + 46));
    header.writeUInt16LE(extraLength + extra.length, 30);
    header.writeUInt16LE(commentLength + comment.length, 32);
    return Buffer.concat([
      header,
      bytes.subarray(offset + 46, extraEnd),
      extra,
      bytes.subarray(extraEnd, extraEnd + commentLength),
      comment,
    ]);
  });
  const directory = Buffer.concat(entries);
  const endRecord = Buffer.from(bytes.subarray(end));
  endRecord.writeUInt32LE(directory.length, 12);
  return Buffer.concat([bytes.subarray(0, start), directory, endRecord]);
}

function withoutWorksheets(bytes: Buffer) {
  const archive = CFB.read(bytes, { type: "buffer" });
  const index = (archive.FullPaths as string[]).findIndex((entry) =>
    entry.endsWith("xl/workbook.xml"),
  );
  const part = archive.FileIndex[index];
  part.content = Buffer.from(
    Buffer.from(part.content)
      .toString()
      .replace(/<sheets>.*<\/sheets>/u, "<sheets/>"),
  );
  return Buffer.from(CFB.write(archive, { fileType: "zip", type: "buffer" }));
}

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
    expect(zh(error)).toBe("无法识别 CSV 编码，请使用 UTF-8 或 GB18030");

    const noUtf16Mark = Buffer.from([0xff, 0x00, 0x61, 0x00, 0x62, 0x00]);
    expect(failure(() => readCsv(noUtf16Mark)).code).toBe("UNSUPPORTED_ENCODING");
  });

  it("does not take a GB18030 file whose second byte is 0xFE for UTF-16", () => {
    const bytes = Buffer.from([
      0xb7, 0xfe, 0xce, 0xf1, 0xb7, 0xd1, 0x2c, 0xbd, 0xf0, 0xb6, 0xee,
    ]);
    expect(readCsv(bytes).rows).toEqual([["服务费", "金额"]]);
  });

  it.each([
    ["仿", "E4 BB BF"],
    ["ｿ", "EF BD BF"],
    ["ﻀ", "EF BB 80"],
  ])("keeps a leading %s (%s) that only partly matches the byte order mark", (first) => {
    expect(readCsv(Buffer.from(`${first},金额\n1,2`)).rows[0]).toEqual([
      first,
      "金额",
    ]);
  });

  it("drops a UTF-8 byte order mark in front of GB18030 text", () => {
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from([0xbd, 0xf0, 0xb6, 0xee, 0x2c, 0x31]),
    ]);
    expect(readCsv(bytes).rows).toEqual([["金额", "1"]]);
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

  it("splits a bill at its commas when only the IDs end with a tab", () => {
    const lines = fixture("wechat-utf8-bom.csv").toString("utf8").split("\n");
    const header = lines.findIndex((line) => line.startsWith("交易时间,"));
    const { rows } = readCsv(Buffer.from(lines.slice(header).join("\n")));

    expect(rows[0]).toHaveLength(11);
    expect(rows[1]?.slice(5, 10)).toEqual([
      "¥6.20",
      "零钱",
      "支付成功",
      "WX20260715001\t",
      "M001\t",
    ]);
  });

  it("splits a tab-separated file at its tabs, even with commas and empty last cells", () => {
    expect(
      readCsv(Buffer.from("date\tshop\tnote\n2026-07-01\tCafe, East\t\n2026-07-02\tBooks\t\n")).rows,
    ).toEqual([
      ["date", "shop", "note"],
      ["2026-07-01", "Cafe, East", ""],
      ["2026-07-02", "Books", ""],
      [""],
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
      ["2026-07-17 09:00:00", "", "公交"],
    ]);
    first.B2!.z = "0.00";
    first.B5 = { t: "e", v: 0x00 };
    const second = utils.aoa_to_sheet([["ignored"]]);

    expect(readXlsx(workbookBytes(first, second)).rows).toEqual([
      ["交易时间", "金额", "备注"],
      ["2026-07-15 12:30:00", "35.80", "午餐"],
      [],
      ["2026-07-16 08:00:00", "", "地铁"],
      ["2026-07-17 09:00:00", "", "公交"],
    ]);
  });

  const morning = 46_218 + (8 * 3600 + 30 * 60 + 45) / 86_400;

  function dateColumn(cells: CellObject[], date1904 = false) {
    const sheet = utils.aoa_to_sheet([["交易时间"]]);
    cells.forEach((cell, index) => {
      sheet[`A${index + 2}`] = cell;
    });
    sheet["!ref"] = `A1:A${cells.length + 1}`;
    const workbook = utils.book_new();
    utils.book_append_sheet(workbook, sheet, "Sheet1");
    if (date1904) workbook.Workbook = { WBProps: { date1904 } };
    const bytes = write(workbook, { type: "buffer", bookType: "xlsx" });
    return readXlsx(Buffer.from(bytes)).rows.slice(1).map(([value]) => value);
  }

  it("writes a date-time cell as a full timestamp whatever format displays it", () => {
    expect(
      dateColumn([
        { t: "n", v: morning, z: "m/d/yy h:mm" },
        { t: "n", v: morning, z: "yyyy/m/d h:mm" },
        { t: "n", v: morning, z: "YYYY-MM-DD HH:MM:SS" },
        { t: "n", v: morning, z: 'yyyy"年"m"月"d"日" h"时"mm"分"' },
        { t: "n", v: 46_218.999_999_99, z: "m/d/yy h:mm:ss" },
      ]),
    ).toEqual([
      "2026-07-15 08:30:45",
      "2026-07-15 08:30:45",
      "2026-07-15 08:30:45",
      "2026-07-15 08:30:45",
      "2026-07-15 23:59:59",
    ]);
  });

  it("reads 1904-based date serials on their own epoch", () => {
    expect(dateColumn([{ t: "n", v: morning - 1462, z: "m/d/yy h:mm" }], true)).toEqual([
      "2026-07-15 08:30:45",
    ]);
  });

  it("keeps a date-only cell date-only, even when its serial holds a time", () => {
    expect(
      dateColumn([
        { t: "n", v: 46_218, z: "m/d/yy" },
        { t: "n", v: morning, z: "yyyy-mm-dd" },
        { t: "n", v: morning, z: "[$-x-sysdate]dddd, mmmm dd, yyyy" },
        { t: "n", v: morning, z: 'm/d/yyyy" (ship date)"' },
        { t: "n", v: morning, z: 'yyyy-mm-dd" ship; date"' },
        { t: "n", v: morning, z: "dd\\t\\h\\ mmm\\ yyyy" },
        { t: "n", v: morning, z: "yyyy-mm-dd_h;yyyy-mm-dd h:mm" },
        { t: "n", v: 46_218.5, z: "[>=50000]yyyy-mm-dd hh:mm;yyyy-mm-dd" },
      ]),
    ).toEqual([
      "2026-07-15",
      "2026-07-15",
      "2026-07-15",
      "2026-07-15",
      "2026-07-15",
      "2026-07-15",
      "2026-07-15",
      "2026-07-15",
    ]);
  });

  it("leaves time-only, text, and out-of-range cells as displayed", () => {
    expect(
      dateColumn([
        { t: "n", v: 0.5, z: "h:mm" },
        { t: "n", v: morning, z: "[$-x-systime]h:mm:ss AM/PM" },
        { t: "s", v: "2026-07-15 12:30", z: "yyyy-mm-dd" },
        { t: "n", v: -1, z: "m/d/yy h:mm" },
      ]),
    ).toEqual(["12:00", "8:30:45 AM", "2026-07-15 12:30", ""]);
  });

  it("reads the whole number when the format displays only part of it", () => {
    expect(
      dateColumn([
        { t: "n", v: 12.56, z: "0" },
        { t: "n", v: 12.56, z: "#,##0.0" },
        { t: "n", v: -1_234.5, z: "#,##0" },
        { t: "n", v: 1_500, z: '0.0,"k"' },
        { t: "n", v: 2_026_071_500_001_234 },
        { t: "n", v: 1_234_567_890_123 },
      ]),
    ).toEqual(["12.56", "12.56", "-1234.5", "1500", "2026071500001234", "1234567890123"]);
  });

  it("keeps the displayed text of a number that shows its cents", () => {
    expect(
      dateColumn([
        { t: "n", v: 1_234.5, z: '"¥"#,##0.00' },
        { t: "n", v: 30.429_999_999_999_996, z: "0.00" },
        { t: "n", v: 30.429_999_999_999_996 },
        { t: "n", v: 12.565, z: "0.00" },
        { t: "n", v: 0.5, z: "0%" },
        { t: "n", v: 35, z: "0" },
      ]),
    ).toEqual(["¥1,234.50", "30.43", "30.43", "12.57", "50%", "35"]);
  });

  it("reads an empty first worksheet as no rows", () => {
    expect(readXlsx(workbookBytes(utils.aoa_to_sheet([]))).rows).toEqual([]);
  });

  it("accepts a used range of 10,050 rows and rejects 10,051", () => {
    expect(readXlsx(sheetWithRange("A1:A10050")).rows).toHaveLength(10_050);
    const error = failure(() => readXlsx(sheetWithRange("A1:A10051")));
    expect(error.code).toBe("XLSX_SHEET_LIMIT");
    expect(zh(error)).toBe("工作表行列范围超过安全限制");
  });

  it("measures a used range that does not start at A1 from its first cell", () => {
    expect(readXlsx(sheetWithRange("A2:A10051")).rows).toHaveLength(10_050);
    expect(readXlsx(sheetWithRange("B1:GS2")).rows[0]).toHaveLength(200);
  });

  it("rejects a workbook without worksheets", () => {
    const error = failure(() =>
      readXlsx(withoutWorksheets(workbookBytes(utils.aoa_to_sheet([["amount"]])))),
    );
    expect(error.code).toBe("EMPTY_WORKBOOK");
    expect(zh(error)).toBe("工作簿中没有可读取的工作表");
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
    const csv = failure(() =>
      readXlsx(Buffer.from("amount\n1.00\n2.00\n3.00\n4.00\n5.00")),
    );
    expect(csv.code).toBe("INVALID_XLSX");
    expect(zh(csv)).toBe("XLSX 压缩目录不完整");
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
    const error = failure(() => readXlsx(manyEntries));
    expect(error.code).toBe("XLSX_TOO_COMPLEX");
    expect(zh(error)).toBe("暂不支持 ZIP64 工作簿");

    const farDirectory = Buffer.from(valid);
    farDirectory.writeUInt32LE(0xffffffff, zipEnd(valid) + 16);
    expect(failure(() => readXlsx(farDirectory)).code).toBe("XLSX_TOO_COMPLEX");

    const hugeEntry = failure(() =>
      readXlsx(declareUncompressedSizes(valid, [0xffffffff])),
    );
    expect(hugeEntry.code).toBe("XLSX_TOO_COMPLEX");
    expect(zh(hugeEntry)).toBe("暂不支持 ZIP64 工作簿");
  });

  it("rejects more than 5,000 file entries", () => {
    const tooMany = Buffer.from(valid);
    tooMany.writeUInt16LE(5_001, zipEnd(valid) + 10);
    const error = failure(() => readXlsx(tooMany));
    expect(error.code).toBe("XLSX_EXPANSION_LIMIT");
    expect(zh(error)).toBe("XLSX 文件条目过多");
  });

  it("lets exactly 5,000 file entries past the entry count check", () => {
    const atLimit = Buffer.from(valid);
    atLimit.writeUInt16LE(5_000, zipEnd(valid) + 10);
    expect(failure(() => readXlsx(atLimit)).code).toBe("INVALID_XLSX");
  });

  it("rejects a central directory that is truncated or mislabeled", () => {
    const [firstEntry] = centralDirectoryEntries(valid);
    const mislabeled = Buffer.from(valid);
    mislabeled.writeUInt32LE(0, firstEntry!);
    const error = failure(() => readXlsx(mislabeled));
    expect(error.code).toBe("INVALID_XLSX");
    expect(zh(error)).toBe("XLSX 压缩目录不完整");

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

  it("walks past extra fields and comments in the ZIP directory", () => {
    expect(readXlsx(withDirectoryExtras(valid)).rows).toEqual([
      ["amount"],
      ["1.00"],
    ]);
  });

  it("rejects a ZIP archive that holds no workbook", () => {
    const error = failure(() => readXlsx(zipWithTextFile()));
    expect(error.code).toBe("INVALID_XLSX");
    expect(zh(error)).toBe("XLSX 文件已损坏或格式不受支持");

    const emptyArchive = Buffer.alloc(22);
    emptyArchive.writeUInt32LE(0x06054b50, 0);
    const empty = failure(() => readXlsx(emptyArchive));
    expect(empty.code).toBe("INVALID_XLSX");
    expect(zh(empty)).toBe("XLSX 文件已损坏或格式不受支持");
  });
});
