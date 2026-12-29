import { requireCurrentUserForRender } from "@/lib/auth/session";
import { getTForRender } from "@/lib/i18n/server";
import { recurringExpenseService } from "@/services/recurring-expense-service";
import { calendarDate } from "@/services/recurring-expense-service/calendar";
import { transactionService } from "@/services/transaction-service";
import { FixedExpenses } from "./fixed-expenses";

export async function generateMetadata() {
  const t = await getTForRender();
  return { title: t("Fixed expenses", "固定支出") };
}

export default async function RecurringPage() {
  const user = await requireCurrentUserForRender();
  const now = new Date();
  const categories = transactionService.listCategories(user.id)
    .filter((category) => category.kind !== "income")
    .map(({ id, name }) => ({ value: id, label: name }));
  return <FixedExpenses data={recurringExpenseService.list(user.id, now, user.timezone)}
    today={calendarDate(now, user.timezone)} timezone={user.timezone} categories={categories} />;
}
