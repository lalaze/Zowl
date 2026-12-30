import { handle } from "@/app/api/handler";
import { localizedDataResponse } from "@/lib/api-response";
import { screenshotRecognitionService } from "@/services/screenshot-recognition-service";

type RouteContext = { params: Promise<{ jobId: string }> };

export function GET(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { jobId } = await context.params;
    return localizedDataResponse(screenshotRecognitionService.getReview(user.id, jobId));
  });
}
