import { z } from "zod";

import { handle, readJson } from "@/app/api/handler";
import { localizedDataResponse } from "@/lib/api-response";
import {
  receiptDecisionSchema,
  receiptItemEditSchema,
  screenshotRecognitionService,
} from "@/services/screenshot-recognition-service";

const decisionRequestSchema = z
  .object({ decision: receiptDecisionSchema })
  .strict();
const adoptionRequestSchema = z.object({ action: z.literal("adopt_ai") }).strict();

type RouteContext = {
  params: Promise<{ jobId: string; itemId: string }>;
};

export function PATCH(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const body = await readJson(request);
    const { jobId, itemId } = await context.params;
    const decisionRequest = decisionRequestSchema.safeParse(body);
    const adoptionRequest = adoptionRequestSchema.safeParse(body);
    const result = decisionRequest.success
      ? screenshotRecognitionService.setDecision(
          user.id,
          jobId,
          itemId,
          decisionRequest.data.decision,
        )
      : adoptionRequest.success
        ? screenshotRecognitionService.adoptAiCategorySuggestion(
            user.id,
            jobId,
            itemId,
          )
        : screenshotRecognitionService.updateItem(
            user.id,
            jobId,
            itemId,
            receiptItemEditSchema.parse(body),
          );
    return localizedDataResponse(result);
  });
}
