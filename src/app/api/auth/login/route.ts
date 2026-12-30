import { dataResponse } from "@/lib/api-response";
import { createSession } from "@/lib/auth/session";

import { authenticate } from "../authenticate";

export function POST(request: Request) {
  return authenticate(request, async (user) => {
    await createSession(user.id);
    return dataResponse({ user });
  });
}
