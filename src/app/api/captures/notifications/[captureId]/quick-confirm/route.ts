import { handle, readJson } from "@/app/api/handler";
import { localizedDataResponse } from "@/lib/api-response";
import { notificationCaptureService } from "@/services/notification-capture-service";

type RouteContext = { params: Promise<{ captureId: string }> };

export function POST(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { captureId } = await context.params;
    const result = notificationCaptureService.quickConfirm(user.id, captureId, await readJson(request));
    return localizedDataResponse(result, { status: result.status === "needs_review" ? 409 : 200 });
  });
}
