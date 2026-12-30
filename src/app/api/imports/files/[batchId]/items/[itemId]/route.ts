import { z } from "zod";

import { handle, readJson } from "@/app/api/handler";
import { localizedDataResponse } from "@/lib/api-response";
import { importService } from "@/services/import-service";
import { importItemEditSchema } from "@/services/import-service/cleaner";

const requestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("decision"),
    decision: z.enum(["skip", "import", "import_anyway"]),
  }),
  z.object({
    action: z.literal("update"),
    data: importItemEditSchema,
  }),
  z.object({ action: z.literal("adopt_ai") }),
  z.object({
    action: z.literal("resolve_enrichment"),
    resolutions: z.partialRecord(
      z.enum([
        "merchantName",
        "description",
        "paymentMethod",
        "categoryId",
      ]),
      z.enum(["keep_current", "use_bill"]),
    ),
  }),
]);

type RouteContext = {
  params: Promise<{ batchId: string; itemId: string }>;
};

export function PATCH(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const input = requestSchema.parse(await readJson(request));
    const { batchId, itemId } = await context.params;
    const result =
      input.action === "decision"
        ? importService.setItemDecision(
            user.id,
            batchId,
            itemId,
            input.decision,
          )
        : input.action === "update"
          ? importService.updateItem(user.id, batchId, itemId, input.data)
          : input.action === "adopt_ai"
            ? importService.adoptAiCategorySuggestion(user.id, batchId, itemId)
            : importService.setEnrichmentResolution(
                user.id,
                batchId,
                itemId,
                input.resolutions,
              );
    return localizedDataResponse(result);
  });
}
