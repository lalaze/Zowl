import { z, ZodError } from "zod";

import { readJson } from "@/app/api/handler";
import {
  errorResponse,
  isSameOrigin,
  originMismatchResponse,
  serviceErrorResponse,
  validationErrorResponse,
} from "@/lib/api-response";
import type { SessionUser } from "@/lib/auth/session";
import { authService } from "@/services/auth-service";

const loginSchema = z.object({
  email: z.email("Enter a valid email address").transform((value) => value.toLowerCase()),
  password: z.string().min(1, "Enter your password").max(200),
});

/** Checks email and password, then lets `signIn` issue the kind of session the route offers. */
export async function authenticate(
  request: Request,
  signIn: (user: SessionUser) => Response | Promise<Response>,
) {
  if (!isSameOrigin(request)) return originMismatchResponse();

  let input: z.infer<typeof loginSchema>;
  try {
    input = loginSchema.parse(await readJson(request));
  } catch (error) {
    return error instanceof ZodError
      ? validationErrorResponse(error)
      : serviceErrorResponse(error);
  }

  const result = await authService.authenticateLogin(input);
  if (result.status === "rate_limited") {
    return errorResponse(
      429,
      "RATE_LIMITED",
      "Too many login attempts. Try again later",
      undefined,
      { headers: { "Retry-After": String(result.retryAfterSeconds) } },
    );
  }
  if (result.status === "invalid") {
    return errorResponse(401, "INVALID_CREDENTIALS", "Incorrect email or password");
  }
  if (result.status === "disabled") {
    return errorResponse(403, "ACCOUNT_DISABLED", "Account disabled. Contact the administrator");
  }
  if (result.status === "not_initialized") {
    return errorResponse(
      503,
      "NOT_INITIALIZED",
      "System not initialized. Create an administrator through the web app first",
    );
  }
  return signIn(result.user);
}
