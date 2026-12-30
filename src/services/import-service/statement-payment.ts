import { cleanParsedTransaction } from "@/services/import-service/cleaner";
import { valueFrom } from "@/services/import-service/parsers/helpers";
import type { FieldMapping } from "@/services/import-service/types";

type PaymentFacts = { amountMinor: number | null; currency: string; transactionTime: string | null };

/** Amount, currency and time of a payment as one comparable text. */
export function paymentKey({ amountMinor, currency, transactionTime }: PaymentFacts) {
  return amountMinor && transactionTime ? `${amountMinor}|${currency}|${transactionTime}` : null;
}

/** Reads a stored row of a generic statement again, as it was before any edit. */
export function statementPayment(rawData: Record<string, unknown>, mapping: FieldMapping | null) {
  const record = rawData as Record<string, string>;
  const value = (field: keyof FieldMapping) => valueFrom(record, mapping ?? {}, field);
  return cleanParsedTransaction({
    rowNumber: 0,
    rawData: record,
    source: "other",
    amount: value("amount"),
    currency: value("currency"),
    transactionTime: value("transactionTime"),
  }).data;
}
