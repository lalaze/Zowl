import { handle, readJson } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import {
  accountManagementService,
  accountPasswordResetInputSchema,
} from "@/services/account-management-service";

type RouteContext = { params: Promise<{ id: string }> };

export function PATCH(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { id } = await context.params;
    const input = accountPasswordResetInputSchema.parse(await readJson(request));
    return dataResponse(await accountManagementService.resetPassword(user.id, id, input));
  }, { admin: true });
}
