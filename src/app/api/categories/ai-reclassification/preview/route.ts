import { handle, readJson } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import { getLocale } from "@/lib/i18n/server";
import {
  historicalAiPreviewSchema,
  historicalAiReclassificationService,
} from "@/services/ai-categorization-service";

export function POST(request: Request) {
  return handle(request, async (user) => {
    const input = historicalAiPreviewSchema.parse(await readJson(request));
    return dataResponse(
      await historicalAiReclassificationService.preview(user.id, input, await getLocale()),
    );
  });
}
