import {
  findHeaderRow,
  headerByPriority,
  headerMatches,
  parserMetadata,
  parseRows,
  valueByAliases,
} from "@/services/import-service/parsers/helpers";
import type {
  BillParser,
  CanonicalImportField,
  FieldMapping,
  ImportSource,
  ParsedFile,
  ParsedTransaction,
} from "@/services/import-service/types";

/** What tells one payment platform's export apart from another's. */
export type PlatformBillFormat = {
  source: ImportSource;
  /** Header names per field, most preferred first. */
  aliases: Record<CanonicalImportField, string[]>;
  /** Points a header row earns for having any of the listed headers. */
  headerScores: Array<[headers: string[], points: number]>;
  /** Text near the top of the file that names the platform. */
  marker: RegExp;
};

export abstract class PlatformBillParser implements BillParser {
  readonly source: ImportSource;

  constructor(protected readonly format: PlatformBillFormat) {
    this.source = format.source;
  }

  protected value(record: Record<string, string>, field: CanonicalImportField) {
    return valueByAliases(record, this.format.aliases[field]);
  }

  private headerScore(headers: string[]) {
    return this.format.headerScores.reduce(
      (score, [aliases, points]) =>
        score + (headers.some((header) => headerMatches(header, aliases)) ? points : 0),
      0,
    );
  }

  private headerIndex(file: ParsedFile) {
    return findHeaderRow(file.rows, (headers) => this.headerScore(headers));
  }

  canParse(file: ParsedFile) {
    const index = this.headerIndex(file);
    const mentionsPlatform = file.rows
      .slice(0, 20)
      .some((row) => this.format.marker.test(row.join(" ")));
    return index >= 0 && (this.headerScore(file.rows[index]) >= 8 || mentionsPlatform);
  }

  metadata(file: ParsedFile) {
    const index = this.headerIndex(file);
    const mapping = Object.fromEntries(
      Object.entries(this.format.aliases)
        .map(([field, aliases]) => [field, headerByPriority(file.rows[index], aliases)])
        .filter((entry): entry is [string, string] => Boolean(entry[1])),
    ) as FieldMapping;
    return parserMetadata(file, index, mapping);
  }

  async parse(file: ParsedFile): Promise<ParsedTransaction[]> {
    return parseRows(file, this.source, this.metadata(file), (record, field) =>
      this.value(record, field),
    );
  }
}
