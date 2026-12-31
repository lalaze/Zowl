"use client";

import {
  AlertCircle,
  ChevronDown,
  Pencil,
} from "lucide-react";
import { useRef } from "react";

import { useLocale, useT } from "@/components/i18n/i18n-provider";
import { useLedgerTimeZone } from "@/components/layout/ledger-time-zone";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/money";
import { formatTransactionDate } from "@/lib/transaction-display";

import type { CategoryOption, ReviewItem } from "./import-item-editor";
import {
  ImportReviewActions,
  ImportReviewComplete,
  ImportReviewDialogShell,
  useImportReviewDialog,
} from "./import-review-dialog-shell";

export function ImportErrorReviewDialog({
  batchId,
  item,
  categories,
  remainingCount,
}: {
  batchId: string;
  item: ReviewItem | null;
  categories: CategoryOption[];
  remainingCount: number;
}) {
  const t = useT();
  const review = useImportReviewDialog(
    batchId,
    "reviewErrors",
    item,
    t("Failed to skip. Try again later", "跳过失败，请稍后重试"),
  );
  const { close } = review;
  const locale = useLocale();
  const timeZone = useLedgerTimeZone();
  const editorRegionRef = useRef<HTMLDivElement>(null);

  function startEditing() {
    review.startEditing();
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        editorRegionRef.current?.scrollIntoView({
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "auto"
            : "smooth",
          block: "nearest",
        });
      });
    });
  }

  const data = item?.normalizedData;

  return (
    <ImportReviewDialogShell
      backdropLabel={t("Close error review", "关闭错误核对")}
      titleId="import-error-dialog-title"
      descriptionId="import-error-dialog-description"
      badge={
        <Badge variant={item ? "danger" : "success"}>
          {item
            ? t(
                `Remaining: ${remainingCount} transactions`,
                `还剩 ${remainingCount} 笔`,
              )
            : t("Review complete", "核对完成")}
        </Badge>
      }
      subtitle={t("Review parsing errors", "逐笔处理解析错误")}
      title={
        item
          ? t(
              `Row ${item.rowNumber} needs attention`,
              `第 ${item.rowNumber} 行需要处理`,
            )
          : t("All parsing errors resolved", "所有解析错误均已处理")
      }
      description={
        item
          ? t(
              "Correct the fields and import, or explicitly skip this item.",
              "请修正字段后导入，或明确跳过这一笔。",
            )
          : t(
              "Return to review to resolve duplicates or confirm the import.",
              "现在可以返回核对页，继续处理重复提示或确认导入。",
            )
      }
      onClose={close}
    >
      {!item ? (
        <ImportReviewComplete
          className="min-h-full"
          message={t("All error records reviewed", "错误记录已逐笔处理完毕")}
          onClose={close}
        />
      ) : (
        <div className="flex min-h-full flex-col p-5 sm:p-6">
          <div className="rounded-2xl border-2 border-divider bg-tint-sky p-4">
            <p className="flex items-center gap-2 text-sm font-black text-danger">
              <AlertCircle className="size-4" />
              {t("Parsing failure reason", "解析失败原因")}
            </p>
            <div className="mt-2 space-y-1.5">
              {item.validationErrors.map((issue) => (
                <p
                  key={`${issue.field}-${issue.code}`}
                  className="text-sm font-semibold text-danger"
                >
                  {issue.message}
                </p>
              ))}
            </div>
          </div>

          <div className="mt-4 grid gap-3 rounded-2xl border-2 border-divider bg-tint-berry p-4 sm:grid-cols-3">
            <div>
              <p className="text-xs font-semibold text-subtle">
                {t("Counterparty", "交易对方")}
              </p>
              <p className="mt-1 font-black text-foreground">
                {data?.merchantName ?? data?.description ?? t("Incomplete", "待补充")}
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold text-subtle">
                {t("Amount", "金额")}
              </p>
              <p className="mt-1 font-black tabular-nums text-foreground">
                {data?.amountMinor != null
                  ? formatMoney(data.amountMinor, data.currency)
                  : t("Needs correction", "待修正")}
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold text-subtle">
                {t("Transaction time", "交易时间")}
              </p>
              <p className="mt-1 font-bold text-foreground">
                {data?.transactionTime
                  ? formatTransactionDate(data.transactionTime, true, locale, timeZone)
                  : t("Needs correction", "待修正")}
              </p>
            </div>
          </div>

          <details className="mt-4 rounded-2xl border-2 border-divider bg-surface p-3 text-xs text-muted">
            <summary className="cursor-pointer font-extrabold text-foreground">
              {t("View original file row", "查看原始文件行")}{" "}
              <ChevronDown className="inline size-3" />
            </summary>
            <dl className="mt-2 grid gap-x-4 gap-y-1 rounded-xl bg-surface-muted p-3 sm:grid-cols-2">
              {Object.entries(item.rawData)
                .filter((entry) => String(entry[1] ?? "").trim())
                .map(([key, value]) => (
                  <div key={key} className="flex min-w-0 gap-2">
                    <dt className="shrink-0 text-subtle">{key}</dt>
                    <dd className="truncate font-semibold text-foreground">
                      {String(value)}
                    </dd>
                  </div>
                ))}
            </dl>
          </details>

          <ImportReviewActions
            review={review}
            item={item}
            categories={categories}
            editorRef={editorRegionRef}
            errorClassName="rounded-2xl border-2 border-divider bg-tint-berry px-3 py-2 font-semibold text-danger"
            className="mt-auto"
          >
            <Button type="button" onClick={startEditing}>
              <Pencil className="size-4" />
              {t("Edit manually", "手动修改")}
            </Button>
          </ImportReviewActions>
        </div>
      )}
    </ImportReviewDialogShell>
  );
}
