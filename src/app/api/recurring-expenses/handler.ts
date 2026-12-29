import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { dataResponse, errorResponse, invalidJsonResponse, isSameOrigin, serviceErrorResponse, validationErrorResponse } from "@/lib/api-response";
import { getCurrentUser, type SessionUser } from "@/lib/auth/session";
import { getLocale } from "@/lib/i18n/server";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import { RecurringExpenseError } from "@/services/recurring-expense-service";

export async function handle(
  request: Request,
  run: (user: SessionUser, body: unknown) => unknown,
  status = 200,
) {
  const user = await getCurrentUser();
  if (!user) return errorResponse(401, "UNAUTHENTICATED", "Sign in first");
  let body: unknown;
  if (request.method !== "GET" && request.method !== "HEAD") {
    if (!isSameOrigin(request)) return errorResponse(403, "ORIGIN_MISMATCH", "Untrusted request origin");
    try {
      body = await request.json();
    } catch {
      return invalidJsonResponse();
    }
  }
  try {
    return dataResponse(run(user, body), { status });
  } catch (error) {
    if (error instanceof ZodError) return validationErrorResponse(error);
    if (error instanceof RecurringExpenseError) {
      return NextResponse.json({
        error: { code: error.code, message: localizeServerMessage(error.message, await getLocale()) },
        occurrence: error.occurrence,
      }, { status: error.status });
    }
    return serviceErrorResponse(error);
  }
}
