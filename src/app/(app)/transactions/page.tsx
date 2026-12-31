import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { QuickTransactionEntry } from "@/components/transactions/quick-transaction-entry";
import { TransactionFilters } from "@/components/transactions/transaction-filters";
import { TransactionList } from "@/components/transactions/transaction-list";
import { PagerNav } from "@/components/ui/pager-nav";
import { requireCurrentUserForRender } from "@/lib/auth/session";
import { translator } from "@/lib/i18n/locale";
import { getLocaleForRender, getTForRender } from "@/lib/i18n/server";
import { localizeServerData } from "@/lib/i18n/server-messages";
import { calendarDate } from "@/services/recurring-expense-service/calendar";
import { screenshotRecognitionService } from "@/services/screenshot-recognition-service";
import { transactionService } from "@/services/transaction-service";
import {
  transactionListQuerySchema,
  type TransactionListQuery,
} from "@/services/transaction-service/schema";

import { listSearch, type TransactionsSearchParams } from "./list-search";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTForRender();
  return { title: t("Transactions", "交易") };
}

function firstValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function pageHref(
  query: TransactionListQuery,
  page: number,
  navigation: Record<string, string>,
) {
  const params = new URLSearchParams();
  if (query.dateFrom) params.set("dateFrom", query.dateFrom);
  if (query.dateTo) params.set("dateTo", query.dateTo);
  if (query.categoryId) params.set("categoryId", query.categoryId);
  if (query.currency) params.set("currency", query.currency);
  if (query.source) params.set("source", query.source);
  if (query.type) params.set("type", query.type);
  if (query.keyword) params.set("keyword", query.keyword);
  if (query.limit !== 20) params.set("limit", String(query.limit));
  if (page > 1) params.set("page", String(page));
  for (const [key, value] of Object.entries(navigation)) params.set(key, value);
  return `/transactions?${params}`;
}

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<TransactionsSearchParams>;
}) {
  const user = await requireCurrentUserForRender();
  const locale = await getLocaleForRender();
  const t = translator(locale);
  const rawQuery = await searchParams;
  const parsedQuery = transactionListQuerySchema.safeParse({
    dateFrom: firstValue(rawQuery.dateFrom),
    dateTo: firstValue(rawQuery.dateTo),
    categoryId: firstValue(rawQuery.categoryId),
    currency: firstValue(rawQuery.currency),
    source: firstValue(rawQuery.source),
    type: firstValue(rawQuery.type),
    keyword: firstValue(rawQuery.keyword),
    page: firstValue(rawQuery.page),
    limit: firstValue(rawQuery.limit),
  });
  const query = parsedQuery.success
    ? parsedQuery.data
    : transactionListQuerySchema.parse({});
  // Offset pagination is only continuous if the adjacent row hasn't moved.
  const after = firstValue(rawQuery.after);
  const before = firstValue(rawQuery.before);
  if (after || before) {
    const position = after ? (query.page - 1) * query.limit : query.page * query.limit + 1;
    const adjacent = transactionService.listPage(user.id, {
      ...query, page: Math.max(1, position), limit: 1,
    });
    if (adjacent.pagination.page !== position || adjacent.items[0]?.id !== (after || before)) {
      redirect(pageHref(query, 1, { refreshed: "1" }));
    }
  }
  const result = transactionService.listPage(user.id, query);
  // Only the first and last days can extend beyond this page.
  const { page, totalPages } = result.pagination;
  const boundaryTotals: Record<string, typeof result.totals> = {};
  for (const item of [
    page > 1 && result.items.at(0),
    page < totalPages && result.items.at(-1),
  ]) {
    if (!item) continue;
    const day = calendarDate(new Date(item.transactionTime), user.timezone);
    if (boundaryTotals[day]) continue;
    boundaryTotals[day] = query.dateFrom === day && query.dateTo === day
      ? result.totals
      : transactionService.listPage(user.id, {
          ...query, dateFrom: day, dateTo: day, page: 1, limit: 1,
        }).totals;
  }
  const categories = transactionService.listCategories(user.id);
  const recognitionProvider = localizeServerData(
    screenshotRecognitionService.providerInfo(),
    locale,
  );
  const hasFilters = Boolean(
    query.dateFrom ||
      query.dateTo ||
      query.categoryId ||
      query.currency ||
      query.source ||
      query.type ||
      query.keyword,
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("Transactions", "交易")}
        description={t(
          "Every transaction retains its source and editable category. Bulk actions are isolated to your account.",
          "每笔交易都保留来源、分类可随时修改；批量操作只影响你自己的账号。",
        )}
        action={
          <QuickTransactionEntry
            categories={categories}
            recognitionProvider={recognitionProvider}
          />
        }
      />
      <TransactionFilters categories={categories} query={query} />
      {rawQuery.refreshed === "1" ? (
        <p role="status" className="text-sm font-semibold">
          {t("Transactions changed. The list has refreshed from the first page.", "交易列表已变化，已从第一页重新显示。")}
        </p>
      ) : null}
      <TransactionList
        boundaryTotals={boundaryTotals}
        search={listSearch(rawQuery)}
        filtered={hasFilters}
        items={result.items}
        key={result.items.map((item) => item.id).join(":")}
        totalCount={result.pagination.total}
      />
      <PagerNav
        ariaLabel={t("Transaction pagination", "交易分页")}
        page={result.pagination.page}
        totalPages={result.pagination.totalPages}
        previousHref={pageHref(query, page - 1, { before: result.items[0]?.id ?? "" })}
        nextHref={pageHref(query, page + 1, { after: result.items.at(-1)?.id ?? "" })}
        t={t}
        showDisabledChevrons
      />
    </div>
  );
}
