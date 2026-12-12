import { type NextRequest, NextResponse } from "next/server";

import { API_TOKEN_PREFIX } from "@/lib/auth/bearer";
import { localeCookieName, resolveLocale } from "@/lib/i18n/locale";
import { localizeServerMessage } from "@/lib/i18n/server-messages";

const apiTokenBearer = new RegExp(`^Bearer\\s+${API_TOKEN_PREFIX}`);

export function proxy(request: NextRequest) {
  if (request.method === "GET" || request.method === "HEAD") return;
  const authorization = request.headers.get("authorization");
  if (!authorization || !apiTokenBearer.test(authorization.trimStart())) return;

  const locale = resolveLocale(
    request.cookies.get(localeCookieName)?.value,
    request.headers.get("accept-language"),
  );
  return NextResponse.json(
    {
      error: {
        code: "READ_ONLY_TOKEN",
        message: localizeServerMessage(
          "This API token only allows GET and HEAD requests",
          locale,
        ),
      },
    },
    { status: 403 },
  );
}
