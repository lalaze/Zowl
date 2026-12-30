import { handle, readJson } from "@/app/api/handler";
import { dataResponse, localizedDataResponse } from "@/lib/api-response";
import {
  manualPostingAdapter,
  manualPostingInputSchema,
} from "@/services/ledger-transaction/manual-adapter";
import { transactionService } from "@/services/transaction-service";
import { transactionListQuerySchema } from "@/services/transaction-service/schema";

export function GET(request: Request) {
  return handle(request, (user) => {
    const searchParams = new URL(request.url).searchParams;
    const query = transactionListQuerySchema.parse({
      dateFrom: searchParams.get("dateFrom") ?? undefined,
      dateTo: searchParams.get("dateTo") ?? undefined,
      categoryId: searchParams.get("categoryId") ?? undefined,
      uncategorized: searchParams.get("uncategorized") ?? undefined,
      currency: searchParams.get("currency") ?? undefined,
      source: searchParams.get("source") ?? undefined,
      type: searchParams.get("type") ?? undefined,
      keyword: searchParams.get("keyword") ?? undefined,
      page: searchParams.get("page") ?? undefined,
      limit: searchParams.get("limit") ?? undefined,
    });
    return dataResponse(transactionService.listPage(user.id, query));
  });
}

export function POST(request: Request) {
  return handle(request, async (user) => {
    const input = manualPostingInputSchema.parse(await readJson(request));
    const result = manualPostingAdapter.confirm(user.id, input);
    if (result.status === "needs_review") {
      return localizedDataResponse(result, { status: 409 });
    }
    return dataResponse(
      {
        ...result.transaction,
        postingConfirmation: {
          id: result.confirmationId,
          outcome: result.outcome,
        },
      },
      { status: 201 },
    );
  });
}
