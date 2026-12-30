import { handle, readJson } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import { getLocale } from "@/lib/i18n/server";
import {
  aiCategorizationConnectionTestSchema,
  aiCategorizationSettingsService,
} from "@/services/ai-categorization-service";

export function POST(request: Request) {
  return handle(request, async (user) => {
    const input = aiCategorizationConnectionTestSchema.parse(await readJson(request));
    return dataResponse(
      await aiCategorizationSettingsService.testConnection(user.id, input, await getLocale()),
    );
  });
}
