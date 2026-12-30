import { NextResponse } from "next/server";
import { ZodError } from "zod";

import {
  localizeFieldErrors,
  localizeServerData,
  localizeServerMessage,
} from "@/lib/i18n/server-messages";
import { getLocale } from "@/lib/i18n/server";
import { ServiceError } from "@/services/error";

export function dataResponse<T>(data: T, init?: ResponseInit) {
  return NextResponse.json({ data }, init);
}

/**
 * Data that carries server-authored copy clients show verbatim (row warnings
 * and errors, validation issues, provider disclosures), in the requester's
 * language. See `localizeServerData` for the fields it rewrites.
 */
export async function localizedDataResponse<T>(data: T, init?: ResponseInit) {
  return dataResponse(localizeServerData(data, await getLocale()), init);
}

/**
 * Error body in the requester's language (cookie, else Accept-Language).
 * Services keep raising English messages; they are translated only here.
 */
export async function errorResponse(
  status: number,
  code: string,
  message: string,
  fieldErrors?: Record<string, string[] | undefined>,
  init?: Omit<ResponseInit, "status">,
) {
  const locale = await getLocale();
  return NextResponse.json(
    {
      error: {
        code,
        message: localizeServerMessage(message, locale),
        ...(fieldErrors
          ? { fieldErrors: localizeFieldErrors(fieldErrors, locale) }
          : {}),
      },
    },
    { ...init, status },
  );
}

export function originMismatchResponse() {
  return errorResponse(403, "ORIGIN_MISMATCH", "Untrusted request origin");
}

export function validationErrorResponse(error: ZodError) {
  return errorResponse(
    422,
    "VALIDATION_ERROR",
    "Check your entries",
    error.flatten().fieldErrors,
  );
}

export async function serviceErrorResponse(error: unknown) {
  if (!(error instanceof ServiceError)) {
    return errorResponse(500, "INTERNAL_ERROR", "Service temporarily unavailable. Try again later");
  }
  return NextResponse.json(
    {
      error: {
        code: error.code,
        message: localizeServerMessage(error.message, await getLocale()),
      },
      occurrence: error.occurrence,
    },
    {
      status: error.status,
      headers: error.retryAfterSeconds
        ? { "Retry-After": String(error.retryAfterSeconds) }
        : undefined,
    },
  );
}

export function isSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;

  try {
    if (process.env.NODE_ENV === "production") {
      const publicBaseUrl = process.env.PUBLIC_BASE_URL;
      if (!publicBaseUrl) return false;

      const expected = new URL(publicBaseUrl);
      return (
        expected.protocol === "https:" && new URL(origin).origin === expected.origin
      );
    }

    const host = request.headers.get("host");
    return Boolean(host) && new URL(origin).host === host;
  } catch {
    return false;
  }
}
