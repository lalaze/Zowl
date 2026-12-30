import { handle, readJson } from "@/app/api/handler";
import { localizedDataResponse } from "@/lib/api-response";
import {
  aiCategorizationSettingsInputSchema,
  aiCategorizationSettingsService,
} from "@/services/ai-categorization-service";

export function GET(request: Request) {
  return handle(
    request,
    (user) => localizedDataResponse(aiCategorizationSettingsService.getState(user.id)),
    { rethrowUnexpected: true },
  );
}

export function PUT(request: Request) {
  return handle(request, async (user) => {
    const input = aiCategorizationSettingsInputSchema.parse(await readJson(request));
    return localizedDataResponse(aiCategorizationSettingsService.save(user.id, input));
  });
}

export function DELETE(request: Request) {
  return handle(
    request,
    (user) => localizedDataResponse(aiCategorizationSettingsService.reset(user.id)),
    { rethrowUnexpected: true },
  );
}
