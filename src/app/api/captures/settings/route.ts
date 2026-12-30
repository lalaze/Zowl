import { handle, readJson } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import { notificationCaptureService } from "@/services/notification-capture-service";

const options = { signInMessage: "Please log in first" };

export function GET(request: Request) {
  return handle(
    request,
    (user) => dataResponse(notificationCaptureService.getSettings(user.id)),
    options,
  );
}

export function PUT(request: Request) {
  return handle(
    request,
    async (user) =>
      dataResponse(notificationCaptureService.updateSettings(user.id, await readJson(request))),
    options,
  );
}
