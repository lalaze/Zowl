import { dataResponse } from "@/lib/api-response";
import { issueBearerSession } from "@/lib/auth/session";

import { authenticate } from "../authenticate";

export function POST(request: Request) {
  return authenticate(request, (user) => {
    const session = issueBearerSession(user.id);
    return dataResponse({
      tokenType: "Bearer" as const,
      accessToken: session.token,
      expiresAt: session.expiresAt,
      user,
    });
  });
}
