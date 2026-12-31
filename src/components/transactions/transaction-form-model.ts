import { z } from "zod";

import { fromDatetimeLocal, toDatetimeLocal } from "@/lib/date-time";
import { translator, type Translate } from "@/lib/i18n/locale";
import { decimalToMinor } from "@/lib/money";

/** Chinese for the InvalidMoneyError messages `decimalToMinor` throws. */
function moneyErrorMessage(message: string, t: Translate) {
  switch (message) {
    case "Invalid currency format":
      return t(message, "货币格式无效");
    case "Only currencies with two decimal places are supported":
      return t(message, "仅支持两位小数的币种");
    case "Amount exceeds the supported range":
      return t(message, "金额超出支持范围");
    case "Invalid amount format":
      return t(message, "金额格式无效");
    default:
      return message;
  }
}

export function createTransactionFormSchema(t: Translate) {
  return z
    .object({
      type: z.enum(["expense", "income", "transfer", "refund"]),
      amount: z
        .string()
        .trim()
        .min(1, t("Enter an amount", "请输入金额"))
        .max(24, t("Amount is too long", "金额过长")),
      currency: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z]{3}$/u, t("Enter a three-letter currency code", "请输入三位字母币种代码")),
      merchantName: z.string().max(120, t("Merchant name is too long", "商户名称过长")),
      description: z.string().max(240, t("Description is too long", "描述过长")),
      categoryId: z.string(),
      transactionTime: z.string().min(1, t("Choose a transaction time", "请选择交易时间")),
      paymentMethod: z.string().max(80, t("Payment method is too long", "支付方式过长")),
      learnCategoryRule: z.boolean().optional(),
    })
    .superRefine((value, context) => {
      try {
        decimalToMinor(value.amount, value.currency);
      } catch (error) {
        context.addIssue({
          code: "custom",
          path: ["amount"],
          message:
            error instanceof Error
              ? moneyErrorMessage(error.message, t)
              : t("Invalid amount format", "金额格式无效"),
        });
      }
    });
}

export type TransactionFormValues = z.infer<
  ReturnType<typeof createTransactionFormSchema>
>;

export type TransactionCategoryOption = {
  id: string;
  name: string;
  kind: "expense" | "income" | "both";
  color: string | null;
};

const assessment = z.object({
  reasonCode: z.string().nullable(),
  matchedTransactionId: z.string().nullish(),
});

export const transactionMutationSchema = z.object({
  data: z.union([
    z.object({
      id: z.string().min(1),
      postingConfirmation: z.object({
        outcome: z.object({ outcome: z.enum(["posted", "duplicate"]) }),
      }).optional(),
    }),
    z.object({
      status: z.literal("needs_review"),
      items: z.array(z.object({
        assessmentDigest: z.string().nullable(),
        assessment: assessment.nullable(),
        validationIssues: z.array(z.object({ message: z.string() })),
      })),
    }),
    z.object({
      status: z.literal("needs_review"),
      assessmentDigest: z.string(),
      assessment,
    }),
    z.object({ status: z.literal("revision_conflict") }),
  ]).optional(),
  error: z.object({ message: z.string() }).optional(),
});

export type TransactionMutationPayload = z.infer<typeof transactionMutationSchema>;

export type TransactionFormInitialValue = {
  type: TransactionFormValues["type"];
  amount: string;
  currency: string;
  merchantName: string | null;
  description: string | null;
  categoryId: string | null;
  transactionTime: string;
  paymentMethod: string | null;
  currentRevisionId: string | null;
};

export function duplicateReviewMessage(
  reasonCode: string | null,
  t: Translate = translator("en"),
) {
  if (reasonCode === "recurring_expense_near_date") {
    return t("A fixed expense with this amount was posted within 3 days", "前后 3 天内有一笔同金额的固定支出已入账");
  }
  if (reasonCode === "bank_payment_near_time") {
    return t(
      "A bank debit and payment-app transaction may describe the same payment.",
      "一笔银行扣款和一笔支付应用交易可能是同一笔付款。",
    );
  }
  if (reasonCode === "capture_statement_near_time") {
    return t(
      "A phone capture and a WeChat statement row may describe the same payment.",
      "一笔手机记录和一笔微信账单可能是同一笔付款。",
    );
  }
  if (reasonCode === "cross_source_platform_transaction_id") {
    return t(
      "A record from another source has the same platform transaction ID.",
      "另一来源的记录有相同的平台交易号。",
    );
  }
  return t(
    "An existing transaction has a very similar amount, merchant, and time.",
    "已有一笔交易的金额、商户和时间都非常接近。",
  );
}

export function transactionFormDefaultValues(
  initialValue?: TransactionFormInitialValue,
  timeZone?: string,
): TransactionFormValues {
  return initialValue
    ? {
        type: initialValue.type,
        amount: initialValue.amount,
        currency: initialValue.currency,
        merchantName: initialValue.merchantName ?? "",
        description: initialValue.description ?? "",
        categoryId: initialValue.categoryId ?? "",
        transactionTime: toDatetimeLocal(
          initialValue.transactionTime,
          "minutes",
          timeZone,
        ),
        paymentMethod: initialValue.paymentMethod ?? "",
        learnCategoryRule: false,
      }
    : {
        type: "expense",
        amount: "",
        currency: "CNY",
        merchantName: "",
        description: "",
        categoryId: "",
        transactionTime: toDatetimeLocal(new Date().toISOString(), "minutes", timeZone),
        paymentMethod: "",
        learnCategoryRule: false,
      };
}

export function buildTransactionRequestBody({
  values,
  mode,
  initialValue,
  timeZone,
  operationId,
  confirmation,
  assessmentDigest,
}: {
  values: TransactionFormValues;
  mode: "create" | "edit";
  initialValue?: TransactionFormInitialValue;
  timeZone?: string;
  operationId?: string;
  confirmation?: { id: string; version: number };
  assessmentDigest?: string;
}) {
  const base = {
    type: values.type,
    amount: values.amount,
    currency: values.currency,
    merchantName: values.merchantName || null,
    description: values.description || null,
    categoryId: values.categoryId || null,
    transactionTime: fromDatetimeLocal(
      values.transactionTime,
      initialValue?.transactionTime,
      timeZone,
    ),
    paymentMethod: values.paymentMethod || null,
  };
  const duplicateOverride = assessmentDigest
    ? { duplicateOverride: { assessmentDigest } }
    : {};

  if (mode === "edit") {
    return {
      ...base,
      learnCategoryRule: Boolean(values.learnCategoryRule),
      expectedRevisionId: initialValue?.currentRevisionId,
      operationId,
      ...duplicateOverride,
    };
  }

  return {
    ...base,
    confirmation,
    ...duplicateOverride,
  };
}
