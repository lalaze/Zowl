import { ZodError } from "zod";

import { readJson } from "@/app/api/handler";
import {
  dataResponse,
  errorResponse,
  isSameOrigin,
  originMismatchResponse,
  serviceErrorResponse,
  validationErrorResponse,
} from "@/lib/api-response";
import { createSession } from "@/lib/auth/session";
import { getLocale } from "@/lib/i18n/server";
import { ServiceError } from "@/services/error";
import { setupAdminInputSchema, setupService } from "@/services/setup-service";

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return originMismatchResponse();

  try {
    const input = setupAdminInputSchema.parse(await readJson(request));
    const user = await setupService.initializeAdmin(input, await getLocale());
    await createSession(user.id);
    return dataResponse({ user: { ...user, role: "admin" as const } }, {
      status: 201,
    });
  } catch (error) {
    if (error instanceof ZodError) return validationErrorResponse(error);
    if (error instanceof ServiceError) return serviceErrorResponse(error);
    return errorResponse(500, "INTERNAL_ERROR", "Initialization failed. Try again later");
  }
}
