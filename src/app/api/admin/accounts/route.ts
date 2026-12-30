import { handle, readJson } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import { getLocale } from "@/lib/i18n/server";
import {
  accountCreateInputSchema,
  accountListQuerySchema,
  accountManagementService,
} from "@/services/account-management-service";

export function GET(request: Request) {
  return handle(request, (user) => {
    const { searchParams } = new URL(request.url);
    const query = accountListQuerySchema.parse({
      page: searchParams.get("page") ?? undefined,
      limit: searchParams.get("limit") ?? undefined,
    });
    return dataResponse(accountManagementService.list(user.id, query));
  }, { admin: true });
}

export function POST(request: Request) {
  return handle(request, async (user) => {
    const input = accountCreateInputSchema.parse(await readJson(request));
    return dataResponse(
      await accountManagementService.createMember(user.id, input, await getLocale()),
      { status: 201 },
    );
  }, { admin: true });
}
