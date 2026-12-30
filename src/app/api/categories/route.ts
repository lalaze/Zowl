import { handle, readJson } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import {
  categoryCreateSchema,
  categoryManagementService,
} from "@/services/category-management-service";

export function GET(request: Request) {
  return handle(
    request,
    (user) => dataResponse(categoryManagementService.list(user.id)),
    { rethrowUnexpected: true },
  );
}

export function POST(request: Request) {
  return handle(request, async (user) => {
    const input = categoryCreateSchema.parse(await readJson(request));
    return dataResponse(categoryManagementService.create(user.id, input), { status: 201 });
  });
}
