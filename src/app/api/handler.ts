import { ZodError } from "zod";

import {
  errorResponse,
  isSameOrigin,
  originMismatchResponse,
  serviceErrorResponse,
  validationErrorResponse,
} from "@/lib/api-response";
import { getCurrentUser, type SessionUser } from "@/lib/auth/session";
import { ServiceError } from "@/services/error";

type HandleOptions = {
  admin?: true;
  /** Leave unexpected errors to Next.js, which logs them and answers an empty 500. */
  rethrowUnexpected?: true;
  signInMessage?: string;
};

/**
 * Runs a signed-in route: session, then role, then origin (except on reads),
 * and only then `run`, whose errors become the route's error response.
 */
export async function handle(
  request: Request,
  run: (user: SessionUser) => Response | Promise<Response>,
  { admin, rethrowUnexpected, signInMessage = "Sign in first" }: HandleOptions = {},
) {
  const user = await getCurrentUser();
  if (!user) return errorResponse(401, "UNAUTHENTICATED", signInMessage);
  if (admin && user.role !== "admin") {
    return errorResponse(403, "ADMIN_REQUIRED", "Only administrators can manage accounts");
  }
  const reads = request.method === "GET" || request.method === "HEAD";
  if (!reads && !isSameOrigin(request)) return originMismatchResponse();

  try {
    return await run(user);
  } catch (error) {
    if (error instanceof ZodError) return validationErrorResponse(error);
    if (rethrowUnexpected && !(error instanceof ServiceError)) throw error;
    return serviceErrorResponse(error);
  }
}

/** Read the body before parsing anything else: malformed JSON is reported first. */
export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ServiceError("INVALID_JSON", "Request body is not valid JSON", 400);
  }
}
