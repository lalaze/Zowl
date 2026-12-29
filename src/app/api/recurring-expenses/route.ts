import { recurringExpenseService } from "@/services/recurring-expense-service";
import { handle } from "./handler";

export function GET(request: Request) {
  return handle(request, (user) => recurringExpenseService.list(user.id, new Date(), user.timezone));
}

export function POST(request: Request) {
  return handle(request, (user, body) => recurringExpenseService.create(user.id, body, new Date(), user.timezone), 201);
}
