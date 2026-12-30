import { expect, it } from "vitest";

import {
  buildTransactionRequestBody,
  transactionFormDefaultValues,
  type TransactionFormInitialValue,
} from "./transaction-form-model";

const saved: TransactionFormInitialValue = {
  type: "expense",
  amount: "20.00",
  currency: "CNY",
  merchantName: null,
  description: null,
  categoryId: null,
  transactionTime: "2026-07-16T04:30:45.120Z",
  paymentMethod: null,
  currentRevisionId: "revision-1",
};

function edit(changes: { description?: string; transactionTime?: string }) {
  return buildTransactionRequestBody({
    values: { ...transactionFormDefaultValues(saved), ...changes },
    mode: "edit",
    initialValue: saved,
    operationId: "edit-1",
  });
}

it("keeps the exact transaction time when an edit leaves it alone", () => {
  expect(edit({ description: "Lunch" })).toMatchObject({
    description: "Lunch",
    transactionTime: "2026-07-16T04:30:45.120Z",
  });
});

it("sends a transaction time the user picked", () => {
  expect(edit({ transactionTime: "2026-07-15T09:05" }).transactionTime).toBe(
    new Date("2026-07-15T09:05").toISOString(),
  );
});
