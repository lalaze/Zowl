import Papa from "papaparse";
import { read, SSF, utils, type CellObject } from "xlsx";

import type { ParsedFile } from "@/services/import-service/types";

export const MAX_IMPORT_ROWS = 10_000;
const MAX_XLSX_UNCOMPRESSED_BYTES = 80 * 1024 * 1024;
const MAX_XLSX_COLUMNS = 200;

export class TabularFileError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "TabularFileError";
  }
}

function decodeCsv(bytes: Buffer) {
  const [encodings, content] =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? [["utf-16le"], bytes.subarray(2)]
      : [
          ["utf-8", "gb18030"],
          bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
            ? bytes.subarray(3)
            : bytes,
        ];

  for (const encoding of encodings) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(content);
    } catch {}
  }
  throw new TabularFileError(
    "UNSUPPORTED_ENCODING",
    "Cannot recognize CSV encoding. Use UTF-8 or GB18030",
  );
}

// Bills end long IDs with a tab so that spreadsheets keep them as text. Papa
// can take those tabs for the delimiter, so they are left out of its guess.
function guessDelimiter(text: string) {
  return Papa.parse(text.replace(/\t(?=[,\r\n]|$)/g, ""), { preview: 1 }).meta
    .delimiter;
}

function parseCsvRows(bytes: Buffer) {
  const text = decodeCsv(bytes);
  const result = Papa.parse<string[]>(text, {
    delimiter: guessDelimiter(text),
  });

  const firstError = result.errors[0];
  if (firstError) {
    throw new TabularFileError(
      "INVALID_CSV",
      `CSV Page ${(firstError.row ?? 0) + 1} row format is invalid`,
    );
  }

  return result.data;
}

const pad = (value: number) => String(value).padStart(2, "0");

function activeDateFormatCodes(format: string) {
  const sections: string[] = [];
  let current = "";
  for (let index = 0; index < format.length; index += 1) {
    const char = format[index]!;
    if (char === '"') {
      const end = format.indexOf('"', index + 1);
      index = end < 0 ? format.length : end;
    } else if (char === "\\" || char === "_" || char === "*") {
      index += 1;
    } else if (char === ";") {
      sections.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  sections.push(current);
  if (sections.some((section) => /\[[<>=]/u.test(section))) return undefined;
  return sections[0]!.replace(/\[[^\]]*\]/gu, "");
}

function excelDateText(cell: CellObject, date1904: boolean | undefined) {
  const format = String(cell.z ?? "");
  if (cell.t !== "n" || !SSF.is_date(format)) return undefined;
  const codes = activeDateFormatCodes(format);
  if (!codes || !/[yd]/iu.test(codes)) return undefined;

  const parts = SSF.parse_date_code(cell.v, { date1904 });
  if (!parts) return undefined;
  const { y, m, d, H, M, S } = parts;
  const date = `${y}-${pad(m)}-${pad(d)}`;
  return /[hs]/iu.test(codes) ? `${date} ${pad(H)}:${pad(M)}:${pad(S)}` : date;
}

/** The number itself when its format rounds cents away or shortens a long ID. */
function hiddenNumberText(cell: CellObject) {
  if (cell.t !== "n" || typeof cell.v !== "number") return undefined;
  if (SSF.is_date(String(cell.z ?? "")) || cell.w?.includes("%")) return undefined;
  const shown = Number(cell.w?.replace(/[^\d.]/gu, ""));
  if (Math.abs(shown - Math.abs(cell.v)) < 0.0051) return undefined;
  if (Number.isInteger(cell.v)) {
    // A longer number has already lost its last digits in the file.
    return Number.isSafeInteger(cell.v) ? String(cell.v) : undefined;
  }
  return String(Number(cell.v.toPrecision(15)));
}

function parseXlsxRows(bytes: Buffer) {
  const endSignature = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const endOffset = bytes.lastIndexOf(endSignature);
  if (endOffset < 0 || endOffset + 22 > bytes.length) {
    throw new TabularFileError("INVALID_XLSX", "XLSX Incomplete ZIP directory");
  }
  const entryCount = bytes.readUInt16LE(endOffset + 10);
  const centralDirectoryOffset = bytes.readUInt32LE(endOffset + 16);
  if (entryCount === 0xffff || centralDirectoryOffset === 0xffffffff) {
    throw new TabularFileError("XLSX_TOO_COMPLEX", "Currently unsupported: ZIP64 workbook");
  }
  if (entryCount > 5_000) {
    throw new TabularFileError("XLSX_EXPANSION_LIMIT", "XLSX Too many file entries");
  }

  let offset = centralDirectoryOffset;
  let totalUncompressedBytes = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (
      offset + 46 > bytes.length ||
      bytes.readUInt32LE(offset) !== 0x02014b50
    ) {
      throw new TabularFileError("INVALID_XLSX", "XLSX Incomplete ZIP directory");
    }
    const uncompressedBytes = bytes.readUInt32LE(offset + 24);
    if (uncompressedBytes === 0xffffffff) {
      throw new TabularFileError("XLSX_TOO_COMPLEX", "Currently unsupported: ZIP64 workbook");
    }
    totalUncompressedBytes += uncompressedBytes;
    if (totalUncompressedBytes > MAX_XLSX_UNCOMPRESSED_BYTES) {
      throw new TabularFileError(
        "XLSX_EXPANSION_LIMIT",
        "XLSX Uncompressed content exceeds the safety limit",
      );
    }
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    offset += 46 + nameLength + extraLength + commentLength;
  }

  let workbook;
  try {
    workbook = read(bytes, {
      type: "buffer",
      cellNF: true,
      dense: true,
      sheets: 0,
    });
  } catch {
    throw new TabularFileError("INVALID_XLSX", "XLSX File is corrupted or its format is unsupported");
  }

  const sheetName = workbook.SheetNames[0];
  const sheet = sheetName ? workbook.Sheets[sheetName] : undefined;
  if (!sheet) {
    throw new TabularFileError("EMPTY_WORKBOOK", "No readable worksheets in the workbook");
  }

  if (sheet["!ref"]) {
    const range = utils.decode_range(sheet["!ref"]);
    const rowCount = range.e.r - range.s.r + 1;
    const columnCount = range.e.c - range.s.c + 1;
    if (
      rowCount > MAX_IMPORT_ROWS + 50 ||
      columnCount > MAX_XLSX_COLUMNS ||
      rowCount * columnCount > 2_000_000
    ) {
      throw new TabularFileError(
        "XLSX_SHEET_LIMIT",
        "Worksheet dimensions exceed the safety limit",
      );
    }
  }

  const date1904 = workbook.Workbook?.WBProps?.date1904;
  for (const row of sheet["!data"] ?? []) {
    for (const cell of row ?? []) {
      if (cell) cell.w = excelDateText(cell, date1904) ?? hiddenNumberText(cell) ?? cell.w;
    }
  }

  return utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    raw: false,
    defval: "",
    blankrows: true,
  }).map((row) => row.map((value) => String(value ?? "")));
}

export function parseTabularFile(input: {
  originalName: string;
  mimeType: string;
  extension: "csv" | "xlsx";
  bytes: Buffer;
}): ParsedFile {
  const rows =
    input.extension === "csv"
      ? parseCsvRows(input.bytes)
      : parseXlsxRows(input.bytes);

  if (rows.length > MAX_IMPORT_ROWS + 50) {
    throw new TabularFileError(
      "TOO_MANY_ROWS",
      `Maximum rows per import: ${MAX_IMPORT_ROWS.toLocaleString("en-US")} rows`,
    );
  }

  return { ...input, rows };
}
