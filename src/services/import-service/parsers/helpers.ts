import {
  canonicalImportFields,
  type CanonicalImportField,
  type FieldMapping,
  type ImportSource,
  type ParsedFile,
  type ParsedTransaction,
  type ParserMetadata,
} from "@/services/import-service/types";

export const fieldAliases: Record<CanonicalImportField, string[]> = {
  type: ["收/支", "Income/Expense", "收支", "Income/Expense", "交易类型", "Transaction type", "类型", "Type", "type"],
  amount: [
    "金额（元）", "Amount (CNY)",
    "金额(元)", "Amount(CNY)",
    "金额", "Amount",
    "交易金额", "Transaction amount",
    "订单金额（元）", "Order amount (CNY)",
    "amount",
  ],
  transactionTime: [
    "交易时间", "Transaction time",
    "付款时间", "Payment time",
    "交易创建时间", "Transaction creation time",
    "创建时间", "Creation time",
    "time",
    "date",
    "datetime",
  ],
  merchantName: [
    "交易对方", "Counterparty",
    "对方名称", "Counterparty name",
    "商家名称", "Merchant name",
    "商户名称", "Merchant name",
    "merchant",
    "payee",
  ],
  description: [
    "商品名称", "Item name",
    "商品", "Item",
    "商品说明", "Item description",
    "交易说明", "Transaction description",
    "备注", "Notes",
    "description",
    "memo",
  ],
  paymentMethod: ["付款方式", "Payment method", "支付方式", "Payment method", "payment method", "account"],
  platformTransactionId: [
    "支付宝交易号", "Alipay transaction ID",
    "交易号", "Transaction ID",
    "交易单号", "Transaction number",
    "transaction id",
    "transactionid",
    "id",
  ],
  status: ["交易状态", "Transaction status", "当前状态", "Current status", "状态", "Status", "status"],
  currency: ["币种", "Currency", "currency"],
};

function normalizeHeader(value: string) {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/\s/g, "")
    .replace(/[()（）]/g, "");
}

export function headerMatches(header: string, aliases: string[]) {
  const normalized = normalizeHeader(header);
  return aliases.some((alias) => normalizeHeader(alias) === normalized);
}

export function findHeaderRow(
  rows: string[][],
  score: (headers: string[]) => number,
) {
  let best = { index: -1, score: 0 };
  rows.slice(0, 40).forEach((row, index) => {
    const rowScore = score(row);
    if (rowScore > best.score) best = { index, score: rowScore };
  });
  return best.index;
}

function detectMapping(headers: string[]): FieldMapping {
  const mapping: FieldMapping = {};

  (Object.keys(fieldAliases) as CanonicalImportField[]).forEach((field) => {
    const header = headers.find((candidate) =>
      headerMatches(candidate, fieldAliases[field]),
    );
    if (header) mapping[field] = header;
  });

  return mapping;
}

function buildRecord(headers: string[], row: string[]) {
  return headers.reduce<Record<string, string>>((record, header, index) => {
    const key = header || `Unnamed column_${index + 1}`;
    record[key] = String(row[index] ?? "").trim();
    return record;
  }, {});
}

export function valueFrom(
  record: Record<string, string>,
  mapping: FieldMapping,
  field: CanonicalImportField,
) {
  const header = mapping[field];
  return header ? record[header] || undefined : undefined;
}

export function headerByPriority(headers: string[], aliases: string[]) {
  for (const alias of aliases) {
    const header = headers.find((candidate) =>
      headerMatches(candidate, [alias]),
    );
    if (header) return header;
  }
  return undefined;
}

export function valueByAliases(
  record: Record<string, string>,
  aliases: string[],
) {
  const header = headerByPriority(Object.keys(record), aliases);
  return header ? record[header] || undefined : undefined;
}

export function firstValueByAliases(
  record: Record<string, string>,
  aliases: string[],
) {
  const keys = Object.keys(record);
  for (const alias of aliases) {
    const header = keys.find((candidate) => headerMatches(candidate, [alias]));
    if (header && record[header]) return record[header];
  }
  return undefined;
}

function isDataRow(row: string[]) {
  if (!row.some((value) => value.trim())) return false;
  const joined = row.join("").trim();
  return !/^(导出信息|导出时间[:：]|共\d+笔|合计|说明[:：]|[已待](收入|支出)[:：]\d+笔|-{3,}$)/u.test(
    joined,
  );
}

export function parserMetadata(
  file: ParsedFile,
  headerRowIndex: number,
  mapping?: FieldMapping,
): ParserMetadata {
  const headers = file.rows[headerRowIndex].map((value) => value.trim());
  return {
    headerRowNumber: headerRowIndex + 1,
    headers,
    mapping: mapping ?? detectMapping(headers),
  };
}

export function parseRows(
  file: ParsedFile,
  source: ImportSource,
  { headers, headerRowNumber }: ParserMetadata,
  valueOf: (
    record: Record<string, string>,
    field: CanonicalImportField,
  ) => string | undefined,
): ParsedTransaction[] {
  return file.rows
    .slice(headerRowNumber)
    .map((row, index) => ({ row, rowNumber: headerRowNumber + index + 1 }))
    .filter(({ row }) => isDataRow(row))
    .map(({ row, rowNumber }) => {
      const rawData = buildRecord(headers, row);
      return {
        rowNumber,
        rawData,
        source,
        ...Object.fromEntries(
          canonicalImportFields.map((field) => [field, valueOf(rawData, field)]),
        ),
      };
    });
}
