import { recurringExpenseService } from "@/services/recurring-expense-service";
import { handle } from "../handler";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: Context) {
  const { id } = await context.params;
  return handle(request, (user, body) => recurringExpenseService.update(user.id, id, body, new Date(), user.timezone));
}

export async function DELETE(request: Request, context: Context) {
  const { id } = await context.params;
  return handle(request, (user, body) => recurringExpenseService.archive(user.id, id, body, new Date()));
}
