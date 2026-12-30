import { handle } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import { getLocale } from "@/lib/i18n/server";
import { screenshotRecognitionService } from "@/services/screenshot-recognition-service";

type RouteContext = { params: Promise<{ jobId: string }> };

export function POST(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { jobId } = await context.params;
    return dataResponse(
      await screenshotRecognitionService.classifyWithAi(user.id, jobId, await getLocale()),
    );
  });
}
