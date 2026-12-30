import { handle } from "@/app/api/handler";
import { dataResponse, serviceErrorResponse } from "@/lib/api-response";
import { importService } from "@/services/import-service";

type RouteContext = { params: Promise<{ batchId: string }> };

export function POST(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { batchId } = await context.params;
    try {
      const { batch } = importService.confirm(user.id, batchId);
      return dataResponse({
        batchId,
        status: batch.status,
        importedCount: batch.importedCount,
        duplicateCount: batch.duplicateCount,
        skippedCount: batch.skippedCount,
        failedCount: batch.failedCount,
      });
    } catch (error) {
      // The client sent no fields, so a ZodError from the ledger is a server error, not a 422.
      return serviceErrorResponse(error);
    }
  });
}
