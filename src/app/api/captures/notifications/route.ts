import { handle, readJson } from "@/app/api/handler";
import { localizedDataResponse } from "@/lib/api-response";
import { getLocale } from "@/lib/i18n/server";
import { notificationCaptureService } from "@/services/notification-capture-service";

export function GET(request: Request) {
  return handle(request, (user) => {
    const params = new URL(request.url).searchParams;
    return localizedDataResponse(
      notificationCaptureService.list(user.id, {
        status: params.get("status") ?? undefined,
        page: params.get("page") ?? undefined,
        limit: params.get("limit") ?? undefined,
      }),
    );
  });
}

export function POST(request: Request) {
  return handle(request, async (user) => {
    const body = await readJson(request);
    return localizedDataResponse(
      // Generated descriptions and AI reasons follow the device's language.
      await notificationCaptureService.ingest(user.id, body, await getLocale()),
      { status: 201 },
    );
  });
}
