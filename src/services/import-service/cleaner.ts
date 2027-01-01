import { z } from "zod";

import { importDecisions, transactionTypes } from "@/db/schema";
import {
  decimalToMinor,
  isSupportedCurrency,
  minorToDecimal,
} from "@/lib/money";
import { normalizeTransactionTime } from "@/lib/transaction-time";
import type {
  ImportValidationError,
  ImportWarning,
  NormalizedImportTransaction,
  ParsedTransaction,
} from "@/services/import-service/types";

const CLOSED_STATUS_PATTERN =
  /交易关闭|已关闭|已撤销|等待付款|付款失败|支付失败|订单已取消|transaction closed|closed|revoked|awaiting payment|payment failed|order canceled/iu;

function cleanText(value: string | undefined, maxLength: number) {
  const cleaned = value?.normalize("NFKC").replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, maxLength) : null;
}

function searchableText(...values: Array<string | undefined>) {
  return values.filter(Boolean).join(" ").normalize("NFKC").toLocaleLowerCase("en-US");
}

function normalizeType(parsed: ParsedTransaction) {
  const direction = searchableText(parsed.type);
  const material = searchableText(parsed.type, parsed.status, parsed.description);
  // The refund itself can be listed under expenses, as a finished refund or
  // with a negative amount. Any other money that left stays an expense when its
  // status says it was refunded later: that refund is a row of its own.
  const isRefundRow =
    /退款成功|refund success/u.test(searchableText(parsed.status)) ||
    (/^[^\d]*[-−(]/u.test(searchableText(parsed.amount)) &&
      /(?<!不可|不能|不支持)退款|(?<!non-?|not )refund/u.test(searchableText(parsed.description)));
  const paidOut =
    !isRefundRow &&
    /支出|expense/u.test(direction) &&
    !/退款|refund|收入|income/u.test(direction);

  if (!paidOut && /退款|refund/u.test(material)) return "refund" as const;
  if (/不计收支|转账|transfer|excluded from income and expenses/u.test(material)) return "transfer" as const;
  if (!paidOut && /收入|已收入|income|工资/u.test(material)) return "income" as const;
  if (/支出|已支出|expense/u.test(material)) return "expense" as const;
  return null;
}

function normalizeAmount(value: string | undefined, currency: string) {
  if (!value) return null;
  const cleaned = value
    .normalize("NFKC")
    .replace(/[¥￥元\s]/gu, "")
    .replace(/^[-−+]/u, "")
    .replace(/^\((.*)\)$/, "$1");

  try {
    const amountMinor = decimalToMinor(cleaned, currency);
    return amountMinor > 0
      ? { amount: minorToDecimal(amountMinor, currency), amountMinor }
      : null;
  } catch {
    return null;
  }
}

const chinaOffsetMinutes = 8 * 60;
const monthIndex: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const zonedNumericPattern =
  /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[Tt ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?: ?(AM|PM))? ?(?:[zZ]|(?:GMT)?([+-])(\d{2}):?(\d{2}))$/iu;
const zonedNamedMonthPattern =
  /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),? )?(?:(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})|(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)) (\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))? (?:[zZ]|(?:GMT)?([+-])(\d{2}):?(\d{2}))$/iu;
const chinaLocalPattern =
  /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?[ T](\d{1,2}):?(\d{2})(?::?(\d{2}))?$/u;

function parseOffsetMinutes(
  sign: string | undefined,
  hours: string | undefined,
  minutes: string | undefined,
) {
  if (!sign) return 0;
  const offsetHours = Number(hours);
  const offsetMinutes = Number(minutes);
  if (offsetHours > 23 || offsetMinutes > 59) return null;
  return (sign === "-" ? -1 : 1) * (offsetHours * 60 + offsetMinutes);
}

// Date.UTC rolls an impossible date or time (Feb 30, 24:00) into a real one,
// so an instant is valid only if its wall clock reads back as written.
function buildZonedIso(
  parts: readonly [number, number, number, number, number, number],
  ms: number,
  offsetMinutes: number,
) {
  const [year, month, day, hour, minute, second] = parts;
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const wallClock = new Date(wallAsUtc);
  const readBack = [
    wallClock.getUTCFullYear(),
    wallClock.getUTCMonth() + 1,
    wallClock.getUTCDate(),
    wallClock.getUTCHours(),
    wallClock.getUTCMinutes(),
    wallClock.getUTCSeconds(),
  ];
  if (!parts.every((part, index) => readBack[index] === part)) return null;
  return new Date(wallAsUtc - offsetMinutes * 60_000).toISOString();
}

export function parseChinaTransactionTime(value: string | undefined) {
  if (!value) return null;
  const normalized = value.normalize("NFKC").trim().replace(/\s+/gu, " ");

  const zonedNumeric = zonedNumericPattern.exec(normalized);
  if (zonedNumeric) {
    const [
      ,
      yearValue,
      monthValue,
      dayValue,
      hourValue,
      minuteValue,
      secondValue,
      fraction,
      meridiem,
      sign,
      offsetHours,
      offsetMinutesValue,
    ] = zonedNumeric;
    const offsetMinutes = parseOffsetMinutes(sign, offsetHours, offsetMinutesValue);
    if (offsetMinutes === null) return null;
    let hour = Number(hourValue);
    if (meridiem) {
      if (hour < 1 || hour > 12) return null;
      hour = (hour % 12) + (meridiem.toUpperCase() === "PM" ? 12 : 0);
    }
    const ms = fraction ? Number(fraction.slice(0, 3).padEnd(3, "0")) : 0;
    return buildZonedIso(
      [
        Number(yearValue),
        Number(monthValue),
        Number(dayValue),
        hour,
        Number(minuteValue),
        Number(secondValue ?? 0),
      ],
      ms,
      offsetMinutes,
    );
  }

  const zonedNamed = zonedNamedMonthPattern.exec(normalized);
  if (zonedNamed) {
    const [
      ,
      monthFirstName,
      monthFirstDay,
      dayFirstDay,
      dayFirstName,
      yearValue,
      hourValue,
      minuteValue,
      secondValue,
      sign,
      offsetHours,
      offsetMinutesValue,
    ] = zonedNamed;
    const offsetMinutes = parseOffsetMinutes(sign, offsetHours, offsetMinutesValue);
    if (offsetMinutes === null) return null;
    const monthName = (monthFirstName ?? dayFirstName)!;
    const dayValue = (monthFirstDay ?? dayFirstDay)!;
    return buildZonedIso(
      [
        Number(yearValue),
        monthIndex[monthName.toLowerCase()]!,
        Number(dayValue),
        Number(hourValue),
        Number(minuteValue),
        Number(secondValue ?? 0),
      ],
      0,
      offsetMinutes,
    );
  }

  const local = chinaLocalPattern.exec(normalized);
  if (!local) return null;

  const [, yearValue, monthValue, dayValue, hourValue, minuteValue, secondValue] = local;
  return buildZonedIso(
    [
      Number(yearValue),
      Number(monthValue),
      Number(dayValue),
      Number(hourValue),
      Number(minuteValue),
      Number(secondValue ?? 0),
    ],
    0,
    chinaOffsetMinutes,
  );
}

function normalizeCurrency(value: string | undefined) {
  const code = cleanText(value, 3)?.toUpperCase() ?? "CNY";
  return code === "人民币" ? "CNY" : code;
}

/** A spreadsheet saves a long ID as "2.02607E+27", the same text for different payments. */
export function isShortenedId(id: string) {
  return /^\d(?:\.\d+)?E\+\d+$/iu.test(id);
}

function cleanPlatformId(value: string | undefined) {
  const id = cleanText(value, 160);
  return id && isShortenedId(id) ? null : id;
}

export function cleanParsedTransaction(parsed: ParsedTransaction) {
  const errors: ImportValidationError[] = [];
  const warnings: ImportWarning[] = [];
  const type = normalizeType(parsed);
  const currency = normalizeCurrency(parsed.currency);
  const currencySupported = isSupportedCurrency(currency);
  const amount = normalizeAmount(parsed.amount, currency);
  const transactionTime = parseChinaTransactionTime(parsed.transactionTime);
  const status = cleanText(parsed.status, 80);

  if (!type) {
    errors.push({ field: "type", code: "MISSING_TYPE", message: "Cannot determine transaction type" });
  }
  if (!currencySupported) {
    errors.push({
      field: "currency",
      code: "UNSUPPORTED_CURRENCY",
      message: "Only currencies with two decimal places are supported",
    });
  }
  if (!amount && currencySupported) {
    errors.push({ field: "amount", code: "INVALID_AMOUNT", message: "Amount is missing or invalid" });
  }
  if (!transactionTime) {
    errors.push({ field: "transactionTime", code: "INVALID_TIME", message: "Transaction time is missing or invalid" });
  }

  const merchantName = cleanText(parsed.merchantName, 120);
  if (!merchantName) {
    warnings.push({ code: "MISSING_MERCHANT", message: "Merchant name is empty. Consider adding it before import" });
  }
  if (status && CLOSED_STATUS_PATTERN.test(status)) {
    warnings.push({ code: "NON_SETTLED_STATUS", message: `“${status}” is excluded from import by default` });
  }

  const data: NormalizedImportTransaction = {
    type,
    amount: amount?.amount ?? "",
    amountMinor: amount?.amountMinor ?? null,
    currency,
    merchantName,
    description: cleanText(parsed.description, 240),
    categoryId: null,
    categoryName: null,
    transactionTime,
    source: parsed.source,
    paymentMethod: cleanText(parsed.paymentMethod, 80),
    platformTransactionId: cleanPlatformId(parsed.platformTransactionId),
    status,
  };

  return {
    data,
    errors,
    warnings,
    shouldSkip: errors.length > 0 || Boolean(status && CLOSED_STATUS_PATTERN.test(status)),
  };
}

export const importItemEditSchema = z.object({
  type: z.enum(transactionTypes),
  amount: z.string().trim().regex(/^\d+(?:\.\d{1,2})?$/u, "Invalid amount format"),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/u)
    .refine(isSupportedCurrency, "Only currencies with two decimal places are supported"),
  merchantName: z.string().trim().max(120).nullable(),
  description: z.string().trim().max(240).nullable(),
  categoryId: z.string().trim().max(80).nullable(),
  transactionTime: z
    .iso.datetime({ offset: true })
    .transform(normalizeTransactionTime),
  paymentMethod: z.string().trim().max(80).nullable(),
  platformTransactionId: z.string().trim().max(160).nullable(),
  status: z.string().trim().max(80).nullable(),
  decision: z.enum(importDecisions),
});

export type ImportItemEditInput = z.infer<typeof importItemEditSchema>;
