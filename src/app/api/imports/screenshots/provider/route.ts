import { handle } from "@/app/api/handler";
import { localizedDataResponse } from "@/lib/api-response";
import { screenshotRecognitionService } from "@/services/screenshot-recognition-service";

export function GET(request: Request) {
  return handle(
    request,
    () => localizedDataResponse(screenshotRecognitionService.providerInfo()),
    { rethrowUnexpected: true },
  );
}
