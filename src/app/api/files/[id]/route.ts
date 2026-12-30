import { handle } from "@/app/api/handler";
import { dataResponse, errorResponse } from "@/lib/api-response";
import { fileStorageService } from "@/services/file-storage-service";

type RouteContext = { params: Promise<{ id: string }> };

export function GET(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { id } = await context.params;
    const { record, bytes } = await fileStorageService.read(user.id, id);
    const encodedName = encodeURIComponent(record.originalName);
    const disposition = record.kind === "screenshot" ? "inline" : "attachment";
    return new Response(Uint8Array.from(bytes), {
      headers: {
        "content-type": record.mimeType,
        "content-length": String(bytes.length),
        "content-disposition": `${disposition}; filename*=UTF-8''${encodedName}`,
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
        "cross-origin-resource-policy": "same-origin",
        ...(record.kind === "screenshot"
          ? { "content-security-policy": "default-src 'none'; sandbox" }
          : {}),
      },
    });
  });
}

export function DELETE(request: Request, context: RouteContext) {
  return handle(request, async (user) => {
    const { id } = await context.params;
    const removed = await fileStorageService.delete(user.id, id);
    if (!removed) return errorResponse(404, "FILE_NOT_FOUND", "File not found");
    return dataResponse({ id });
  });
}
