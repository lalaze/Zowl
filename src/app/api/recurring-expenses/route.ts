import { handle, readJson } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import { recurringExpenseService } from "@/services/recurring-expense-service";

export function GET(request: Request) {
  return handle(request, (user) =>
    dataResponse(recurringExpenseService.list(user.id, new Date(), user.timezone)),
  );
}

export function POST(request: Request) {
  return handle(request, async (user) => {
    const body = await readJson(request);
    return dataResponse(
      recurringExpenseService.create(user.id, body, new Date(), user.timezone),
      { status: 201 },
    );
  });
}
