import { handle, readJson } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import { recurringExpenseService } from "@/services/recurring-expense-service";

type RouteContext = { params: Promise<{ id: string }> };

export function PATCH(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { id } = await context.params;
    const body = await readJson(request);
    return dataResponse(
      recurringExpenseService.update(user.id, id, body, new Date(), user.timezone),
    );
  });
}

export function DELETE(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { id } = await context.params;
    const body = await readJson(request);
    return dataResponse(recurringExpenseService.archive(user.id, id, body, new Date()));
  });
}
