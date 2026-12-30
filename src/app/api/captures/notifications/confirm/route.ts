import { handle, readJson } from "@/app/api/handler";
import { localizedDataResponse } from "@/lib/api-response";
import { notificationCaptureService } from "@/services/notification-capture-service";

export function POST(request: Request) {
  return handle(request, async (user) =>
    localizedDataResponse(
      notificationCaptureService.confirmMany(user.id, await readJson(request)),
    ),
  );
}
