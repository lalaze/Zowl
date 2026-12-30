import { handle, readJson } from "@/app/api/handler";
import { dataResponse, errorResponse } from "@/lib/api-response";
import { ledgerTransactionService } from "@/services/ledger-transaction";
import { transactionAmendmentAdapter } from "@/services/ledger-transaction/amendment-adapter";
import { transactionService } from "@/services/transaction-service";
import {
  transactionAmendmentInputSchema,
  transactionVoidInputSchema,
} from "@/services/transaction-service/schema";

type RouteContext = { params: Promise<{ id: string }> };

export function GET(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { id } = await context.params;
    const transaction = transactionService.get(user.id, id);
    if (!transaction) {
      return errorResponse(404, "TRANSACTION_NOT_FOUND", "Transaction not found");
    }
    return dataResponse(transaction);
  }, { rethrowUnexpected: true });
}

export function PATCH(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const input = transactionAmendmentInputSchema.parse(await readJson(request));
    const { id } = await context.params;
    const result = transactionAmendmentAdapter.amend(user.id, id, input);
    if (result.status !== "completed") {
      return dataResponse(result, { status: 409 });
    }
    return dataResponse({
      ...result.transaction,
      transactionRevision: {
        id: result.revisionId,
        number: result.revisionNumber,
      },
    });
  });
}

export function DELETE(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { operationId, expectedRevisionId } = transactionVoidInputSchema.parse(
      await readJson(request),
    );
    const { id } = await context.params;
    const outcome = ledgerTransactionService.voidTransaction(user.id, {
      operationId,
      targets: [{ transactionId: id, expectedRevisionId }],
    });
    if (outcome.status === "revision_conflict") {
      return dataResponse(outcome, { status: 409 });
    }
    return dataResponse({
      id,
      operationId: outcome.operationId,
      transactionRevision: outcome.targets[0],
    });
  });
}
