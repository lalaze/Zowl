import { handle } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import { getLocale } from "@/lib/i18n/server";
import { importService } from "@/services/import-service";

type RouteContext = { params: Promise<{ batchId: string }> };

export function POST(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { batchId } = await context.params;
    return dataResponse(
      await importService.classifyWithAi(user.id, batchId, await getLocale()),
    );
  });
}
