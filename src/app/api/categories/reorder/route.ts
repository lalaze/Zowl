import { handle, readJson } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import {
  categoryManagementService,
  categoryReorderSchema,
} from "@/services/category-management-service";

export function PATCH(request: Request) {
  return handle(request, async (user) => {
    const { ids } = categoryReorderSchema.parse(await readJson(request));
    return dataResponse(categoryManagementService.reorder(user.id, ids));
  });
}
