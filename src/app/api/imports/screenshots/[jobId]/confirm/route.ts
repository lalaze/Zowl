import { handle } from "@/app/api/handler";
import { dataResponse, serviceErrorResponse } from "@/lib/api-response";
import { screenshotRecognitionService } from "@/services/screenshot-recognition-service";

type RouteContext = { params: Promise<{ jobId: string }> };

export function POST(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { jobId } = await context.params;
    try {
      return dataResponse(screenshotRecognitionService.confirm(user.id, jobId));
    } catch (error) {
      // The client sent no fields, so a ZodError from the ledger is a server error, not a 422.
      return serviceErrorResponse(error);
    }
  });
}
