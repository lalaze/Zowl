import { handle, readJson } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import { fieldMappingSchema, importService } from "@/services/import-service";

type RouteContext = { params: Promise<{ batchId: string }> };

export function PATCH(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const mapping = fieldMappingSchema.parse(await readJson(request));
    const { batchId } = await context.params;
    return dataResponse(await importService.updateMapping(user.id, batchId, mapping));
  });
}
