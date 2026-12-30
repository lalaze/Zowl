import { handle } from "@/app/api/handler";
import { localizedDataResponse } from "@/lib/api-response";
import {
  accountSettingsService,
  storedFileIdSchema,
} from "@/services/category-management-service/account-settings";

type RouteContext = { params: Promise<{ id: string }> };

export function DELETE(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { id } = await context.params;
    return localizedDataResponse(
      await accountSettingsService.removeFile(user.id, storedFileIdSchema.parse(id)),
    );
  });
}
