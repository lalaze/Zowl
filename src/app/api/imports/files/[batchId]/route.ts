import { handle } from "@/app/api/handler";
import { localizedDataResponse } from "@/lib/api-response";
import { importService } from "@/services/import-service";

type RouteContext = { params: Promise<{ batchId: string }> };

export function GET(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { batchId } = await context.params;
    const page = Number.parseInt(new URL(request.url).searchParams.get("page") ?? "1", 10);
    return localizedDataResponse(
      importService.getReview(user.id, batchId, {
        page: Number.isFinite(page) ? page : 1,
      }),
    );
  });
}
