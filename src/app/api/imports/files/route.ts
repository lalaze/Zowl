import { handle } from "@/app/api/handler";
import {
  dataResponse,
  errorResponse,
  serviceErrorResponse,
} from "@/lib/api-response";
import { importService } from "@/services/import-service";
import { fileLimits } from "@/services/file-storage-service";

export function GET(request: Request) {
  return handle(
    request,
    (user) => dataResponse(importService.listBatches(user.id)),
    { rethrowUnexpected: true },
  );
}

export function POST(request: Request) {
  return handle(request, (user) => upload(request, user.id));
}

async function upload(request: Request, userId: string) {
  const contentLength = Number.parseInt(
    request.headers.get("content-length") ?? "0",
    10,
  );
  if (
    Number.isFinite(contentLength) &&
    contentLength > fileLimits.bill + 512 * 1024
  ) {
    return errorResponse(413, "REQUEST_TOO_LARGE", "Upload request exceeds 10 MiB limit");
  }

  try {
    const formData = await request.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return errorResponse(400, "MISSING_FILE", "Choose a statement file");
    }
    return dataResponse(await importService.upload(userId, file), { status: 201 });
  } catch (error) {
    return serviceErrorResponse(error);
  }
}
