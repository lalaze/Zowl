import { handle } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import {
  categoryManagementService,
  merchantRuleIdSchema,
} from "@/services/category-management-service";

type RouteContext = { params: Promise<{ id: string }> };

export function DELETE(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { id } = await context.params;
    return dataResponse(
      categoryManagementService.removeMerchantRule(user.id, merchantRuleIdSchema.parse(id)),
    );
  });
}
