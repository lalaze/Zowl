import type {
  BillParser,
  FieldMapping,
  ParsedFile,
  ParsedTransaction,
} from "@/services/import-service/types";
import {
  fieldAliases,
  findHeaderRow,
  headerMatches,
  parserMetadata,
  parseRows,
  valueFrom,
} from "@/services/import-service/parsers/helpers";

function genericHeaderScore(headers: string[]) {
  return Object.values(fieldAliases).reduce(
    (score, aliases) =>
      score + (headers.some((header) => headerMatches(header, aliases)) ? 1 : 0),
    0,
  );
}

export class GenericCsvBillParser implements BillParser {
  readonly source = "other" as const;

  constructor(private readonly userMapping: FieldMapping = {}) {}

  private headerIndex(file: ParsedFile) {
    const mappedHeaders = new Set(Object.values(this.userMapping));
    const detected = findHeaderRow(
      file.rows,
      (headers) =>
        genericHeaderScore(headers) +
        headers.filter((header) => mappedHeaders.has(header)).length * 2,
    );
    if (detected >= 0) return detected;

    let bestIndex = -1;
    let bestColumnCount = 1;
    file.rows.slice(0, 40).forEach((row, index) => {
      const columnCount = row.filter((value) => value.trim()).length;
      if (columnCount > bestColumnCount) {
        bestIndex = index;
        bestColumnCount = columnCount;
      }
    });
    return bestIndex;
  }

  canParse(file: ParsedFile) {
    return ["csv", "xlsx"].includes(file.extension) && this.headerIndex(file) >= 0;
  }

  metadata(file: ParsedFile) {
    const metadata = parserMetadata(file, this.headerIndex(file));
    return { ...metadata, mapping: { ...metadata.mapping, ...this.userMapping } };
  }

  async parse(file: ParsedFile): Promise<ParsedTransaction[]> {
    const metadata = this.metadata(file);
    return parseRows(file, this.source, metadata, (record, field) =>
      valueFrom(record, metadata.mapping, field),
    );
  }
}
