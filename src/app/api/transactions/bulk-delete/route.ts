import { handle, readJson } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import { ledgerTransactionService } from "@/services/ledger-transaction";
import { bulkVoidSchema } from "@/services/transaction-service/schema";

export function POST(request: Request) {
  return handle(request, async (user) => {
    const command = bulkVoidSchema.parse(await readJson(request));
    const outcome = ledgerTransactionService.voidTransaction(user.id, command);
    if (outcome.status === "revision_conflict") {
      return dataResponse(outcome, { status: 409 });
    }
    return dataResponse({
      operationId: outcome.operationId,
      requestedCount: command.targets.length,
      voidedCount: outcome.targets.length,
      voidedIds: outcome.targets.map((target) => target.transactionId),
    });
  });
}
