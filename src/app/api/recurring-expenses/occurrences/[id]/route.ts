import { recurringExpenseService } from "@/services/recurring-expense-service";
import { handle } from "../../handler";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return handle(request, (user, body) => recurringExpenseService.resolve(user.id, id, body, new Date(), user.timezone));
}
