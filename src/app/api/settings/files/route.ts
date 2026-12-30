import { handle } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import {
  accountSettingsService,
  storedFilesQuerySchema,
} from "@/services/category-management-service/account-settings";

export function GET(request: Request) {
  return handle(request, (user) => {
    const params = new URL(request.url).searchParams;
    const query = storedFilesQuerySchema.parse({
      page: params.get("page") ?? undefined,
      limit: params.get("limit") ?? undefined,
    });
    return dataResponse(accountSettingsService.listFiles(user.id, query));
  }, { rethrowUnexpected: true });
}
