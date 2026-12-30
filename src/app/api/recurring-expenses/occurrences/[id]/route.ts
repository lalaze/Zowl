import { handle, readJson } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import { recurringExpenseService } from "@/services/recurring-expense-service";

type RouteContext = { params: Promise<{ id: string }> };

export function POST(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { id } = await context.params;
    const body = await readJson(request);
    return dataResponse(
      recurringExpenseService.resolve(user.id, id, body, new Date(), user.timezone),
    );
  });
}
