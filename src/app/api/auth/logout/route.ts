import { dataResponse, isSameOrigin, originMismatchResponse } from "@/lib/api-response";
import { clearSession } from "@/lib/auth/session";

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return originMismatchResponse();

  await clearSession();
  return dataResponse({ success: true });
}
