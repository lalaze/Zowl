import { handle, readJson } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import {
  categoryIdSchema,
  categoryManagementService,
  categoryUpdateSchema,
} from "@/services/category-management-service";

type RouteContext = { params: Promise<{ id: string }> };

export function PATCH(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const body = await readJson(request);
    const { id } = await context.params;
    return dataResponse(
      categoryManagementService.update(
        user.id,
        categoryIdSchema.parse(id),
        categoryUpdateSchema.parse(body),
      ),
    );
  });
}

export function DELETE(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { id } = await context.params;
    return dataResponse(categoryManagementService.remove(user.id, categoryIdSchema.parse(id)));
  });
}
