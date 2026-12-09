import { describe, expect, it } from "vitest";

import { localizeServerMessage } from "@/lib/i18n/server-messages";
import {
  ledgerFactsSchema,
  postingConfirmationCommandSchema,
  sourceProvenanceSchema,
  transactionAmendmentCommandSchema,
  transactionVoidCommandSchema,
} from "@/services/ledger-transaction";

const facts = {
  type: "expense",
  amountMinor: 3580,
  currency: "CNY",
  merchantName: "Mountain Cafe",
  description: "Latte",
  categoryId: "food-a",
  transactionTime: "2026-07-16T04:30:00.000Z",
  paymentMethod: "Alipay balance",
};

const capture = {
  kind: "notification_capture",
  captureId: "capture-a",
  platform: "alipay",
  sourcePackage: "com.eg.android.AlipayGphone",
  parserId: "alipay-payment-success",
  parserVersion: 1,
  evidenceDigest: "b".repeat(64),
  platformTransactionId: null,
  platformStatus: "success",
  confidenceBasisPoints: 9500,
};

function zhIssues(result: { success: boolean; error?: { issues: Array<{ path: PropertyKey[]; message: string }> } }) {
  return (result.error?.issues ?? []).map((issue) => ({
    path: issue.path,
    message: localizeServerMessage(issue.message, "zh"),
  }));
}

describe("Ledger command schemas", () => {
  describe("ledger facts", () => {
    it("stores blank optional text as null and trims the rest", () => {
      expect(
        ledgerFactsSchema.parse({
          ...facts,
          merchantName: "  Mountain Cafe  ",
          description: "   ",
          categoryId: "",
          paymentMethod: undefined,
        }),
      ).toEqual({
        ...facts,
        merchantName: "Mountain Cafe",
        description: null,
        categoryId: null,
        paymentMethod: null,
      });
    });

    it("normalises the currency code and the transaction time to UTC", () => {
      expect(
        ledgerFactsSchema.parse({
          ...facts,
          currency: " cny ",
          transactionTime: "2026-07-16T12:30:00+08:00",
        }),
      ).toMatchObject({
        currency: "CNY",
        transactionTime: "2026-07-16T04:30:00.000Z",
      });
    });

    it.each<[string, Record<string, unknown>]>([
      ["a negative amount", { amountMinor: -1 }],
      ["a fractional minor amount", { amountMinor: 35.8 }],
      ["a currency without two decimal places", { currency: "JPY" }],
      ["a currency code that is not three letters", { currency: "CNYY" }],
      ["a time without an offset", { transactionTime: "2026-07-16T12:30:00" }],
      ["a merchant longer than 120 characters", { merchantName: "m".repeat(121) }],
      ["an unknown transaction type", { type: "loan" }],
    ])("rejects %s", (_, change) => {
      expect(ledgerFactsSchema.safeParse({ ...facts, ...change }).success).toBe(false);
    });

    it("accepts a zero amount and the longest merchant name", () => {
      expect(
        ledgerFactsSchema.safeParse({
          ...facts,
          amountMinor: 0,
          merchantName: "m".repeat(120),
        }).success,
      ).toBe(true);
    });

    it("tells the user which currencies are supported", () => {
      expect(
        zhIssues(ledgerFactsSchema.safeParse({ ...facts, currency: "JPY" })),
      ).toEqual([{ path: ["currency"], message: "仅支持两位小数的币种" }]);
    });
  });

  describe("source provenance", () => {
    it("accepts a capture with a SHA-256 evidence digest", () => {
      expect(sourceProvenanceSchema.parse(capture)).toEqual(capture);
      expect(
        sourceProvenanceSchema.parse({ ...capture, kind: "payment_page_capture" }),
      ).toEqual({ ...capture, kind: "payment_page_capture" });
    });

    it.each<[string, Record<string, unknown>]>([
      ["evidence that is not lowercase hex", { evidenceDigest: "B".repeat(64) }],
      ["evidence shorter than a SHA-256 digest", { evidenceDigest: "b".repeat(63) }],
      ["evidence longer than a SHA-256 digest", { evidenceDigest: "b".repeat(65) }],
      ["a platform transaction id", { platformTransactionId: "ALI-1" }],
      ["a status other than success", { platformStatus: "pending" }],
      ["a parser version of zero", { parserVersion: 0 }],
      ["a confidence above 10000 basis points", { confidenceBasisPoints: 10_001 }],
      ["a negative confidence", { confidenceBasisPoints: -1 }],
      ["a blank capture id", { captureId: "   " }],
      ["an unknown platform", { platform: "bank" }],
    ])("rejects a notification or payment page capture with %s", (_, change) => {
      for (const kind of ["notification_capture", "payment_page_capture"]) {
        expect(
          sourceProvenanceSchema.safeParse({ ...capture, kind, ...change }).success,
        ).toBe(false);
      }
    });

    it("accepts both ends of the confidence range", () => {
      for (const confidenceBasisPoints of [0, 10_000]) {
        expect(
          sourceProvenanceSchema.safeParse({ ...capture, confidenceBasisPoints }).success,
        ).toBe(true);
      }
    });

    it("trims a file import's references and stores a blank platform id as null", () => {
      expect(
        sourceProvenanceSchema.parse({
          kind: "file_import",
          importItemId: " import-item-a ",
          batchId: "batch-a",
          fileId: "file-a",
          platform: "alipay",
          platformTransactionId: " ",
          platformStatus: null,
        }),
      ).toEqual({
        kind: "file_import",
        importItemId: "import-item-a",
        batchId: "batch-a",
        fileId: "file-a",
        platform: "alipay",
        platformTransactionId: null,
        platformStatus: null,
      });
    });

    it("rejects a screenshot confidence that is not whole basis points", () => {
      expect(
        sourceProvenanceSchema.safeParse({
          kind: "screenshot_recognition",
          recognitionItemId: "recognition-item-a",
          jobId: "job-a",
          fileId: "screenshot-a",
          providerId: "vision-provider",
          platformTransactionId: null,
          platformStatus: null,
          confidenceBasisPoints: 92.5,
        }).success,
      ).toBe(false);
    });
  });

  describe("references", () => {
    const padded = (value: Record<string, unknown>, keys: string[]) => ({
      ...value,
      ...Object.fromEntries(keys.map((key) => [key, ` ${String(value[key])} `])),
    });

    it.each<[string, Record<string, unknown>, string[]]>([
      [
        "file import",
        {
          kind: "file_import",
          importItemId: "import-item-a",
          batchId: "batch-a",
          fileId: "file-a",
          platform: "alipay",
          platformTransactionId: "ALI-1",
          platformStatus: "Transaction successful",
        },
        ["importItemId", "batchId", "fileId", "platformTransactionId", "platformStatus"],
      ],
      [
        "screenshot",
        {
          kind: "screenshot_recognition",
          recognitionItemId: "recognition-item-a",
          jobId: "job-a",
          fileId: "screenshot-a",
          providerId: "vision-provider",
          platformTransactionId: null,
          platformStatus: null,
          confidenceBasisPoints: 9200,
        },
        ["recognitionItemId", "jobId", "fileId", "providerId"],
      ],
      ["notification", capture, ["captureId", "sourcePackage", "parserId"]],
      [
        "payment page",
        { ...capture, kind: "payment_page_capture" },
        ["captureId", "sourcePackage", "parserId"],
      ],
    ])("resolves a %s source whose references carry stray whitespace", (_, provenance, keys) => {
      expect(sourceProvenanceSchema.parse(padded(provenance, keys))).toEqual(
        provenance,
      );
    });

    it("trims the confirmation identity, item ref and override", () => {
      const item = {
        sourceItemRef: "item-1",
        decision: "post",
        candidate: { facts, provenance: { kind: "manual" } },
        duplicateOverride: { assessmentDigest: "d".repeat(64) },
      };

      expect(
        postingConfirmationCommandSchema.parse({
          identity: { id: " confirmation ", version: 1 },
          items: [
            {
              ...padded(item, ["sourceItemRef"]),
              duplicateOverride: padded(item.duplicateOverride, ["assessmentDigest"]),
            },
          ],
        }),
      ).toEqual({ identity: { id: "confirmation", version: 1 }, items: [item] });
    });

    it("trims an amendment's references", () => {
      const command = {
        transactionId: "transaction-a",
        expectedRevisionId: "revision-a",
        operationId: "amend-1",
        facts,
        learnCategoryRule: true,
      };

      expect(
        transactionAmendmentCommandSchema.parse(
          padded(command, ["transactionId", "expectedRevisionId", "operationId"]),
        ),
      ).toEqual(command);
    });

    it("trims a void command's references", () => {
      const target = { transactionId: "transaction-a", expectedRevisionId: "revision-a" };

      expect(
        transactionVoidCommandSchema.parse({
          operationId: " void-1 ",
          targets: [padded(target, ["transactionId", "expectedRevisionId"])],
        }),
      ).toEqual({ operationId: "void-1", targets: [target] });
    });
  });

  describe("posting confirmation", () => {
    const item = {
      sourceItemRef: "item-1",
      decision: "post",
      candidate: { facts, provenance: { kind: "manual" } },
    };

    it("accepts up to 500 candidates and rejects more", () => {
      const command = (count: number) => ({
        identity: { id: "confirmation", version: 1 },
        items: Array.from({ length: count }, (_, index) => ({
          ...item,
          sourceItemRef: `item-${index}`,
        })),
      });

      expect(postingConfirmationCommandSchema.safeParse(command(500)).success).toBe(true);
      expect(postingConfirmationCommandSchema.safeParse(command(501)).success).toBe(false);
    });

    it.each<[string, Record<string, unknown>]>([
      ["a blank identity", { identity: { id: " ", version: 1 } }],
      ["a version of zero", { identity: { id: "confirmation", version: 0 } }],
      ["an unknown decision", { items: [{ ...item, decision: "maybe" }] }],
      ["a blank source item ref", { items: [{ ...item, sourceItemRef: "" }] }],
    ])("rejects %s", (_, change) => {
      expect(
        postingConfirmationCommandSchema.safeParse({
          identity: { id: "confirmation", version: 1 },
          items: [item],
          ...change,
        }).success,
      ).toBe(false);
    });
  });

  describe("amendment", () => {
    it("does not learn a category rule unless asked", () => {
      expect(
        transactionAmendmentCommandSchema.parse({
          transactionId: "transaction-a",
          expectedRevisionId: "revision-a",
          operationId: "amend-1",
          facts,
        }).learnCategoryRule,
      ).toBe(false);
    });
  });

  describe("voiding", () => {
    const target = (transactionId: string) => ({
      transactionId,
      expectedRevisionId: `revision-of-${transactionId}`,
    });

    it("accepts one to 100 distinct targets", () => {
      for (const count of [1, 100]) {
        expect(
          transactionVoidCommandSchema.safeParse({
            operationId: "void-1",
            targets: Array.from({ length: count }, (_, index) => target(`t-${index}`)),
          }).success,
        ).toBe(true);
      }
    });

    it.each<[string, number]>([
      ["no targets", 0],
      ["more than 100 targets", 101],
    ])("rejects %s", (_, count) => {
      expect(
        transactionVoidCommandSchema.safeParse({
          operationId: "void-1",
          targets: Array.from({ length: count }, (_, index) => target(`t-${index}`)),
        }).success,
      ).toBe(false);
    });

    it("points at the repeated target", () => {
      expect(
        zhIssues(
          transactionVoidCommandSchema.safeParse({
            operationId: "void-1",
            targets: [target("t-1"), target("t-2"), target("t-1")],
          }),
        ),
      ).toEqual([
        {
          path: ["targets", 2, "transactionId"],
          message: "一次作废中不能重复包含同一笔交易",
        },
      ]);
    });
  });
});
