import { handle, readJson } from "@/app/api/handler";
import { localizedDataResponse } from "@/lib/api-response";
import { notificationCaptureService } from "@/services/notification-capture-service";

type RouteContext = { params: Promise<{ captureId: string }> };

export function GET(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { captureId } = await context.params;
    return localizedDataResponse(notificationCaptureService.get(user.id, captureId));
  });
}

export function PATCH(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { captureId } = await context.params;
    return localizedDataResponse(
      notificationCaptureService.edit(user.id, captureId, await readJson(request)),
    );
  });
}
