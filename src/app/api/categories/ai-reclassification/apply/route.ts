import { handle, readJson } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import {
  historicalAiApplySchema,
  historicalAiReclassificationService,
} from "@/services/ai-categorization-service";

export function POST(request: Request) {
  return handle(request, async (user) => {
    const input = historicalAiApplySchema.parse(await readJson(request));
    return dataResponse(historicalAiReclassificationService.apply(user.id, input));
  });
}
