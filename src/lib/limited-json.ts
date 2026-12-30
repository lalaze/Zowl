export const MAX_PROVIDER_RESPONSE_BYTES = 1024 * 1024;

export type LimitedJsonFailure =
  | "INVALID_PROVIDER_CONTENT_TYPE"
  | "PROVIDER_RESPONSE_TOO_LARGE"
  | "INVALID_PROVIDER_JSON";

function isJsonContentType(value: string | null) {
  const mediaType = value?.split(";", 1)[0]?.trim().toLowerCase();
  return (
    mediaType === "application/json" ||
    (mediaType?.startsWith("application/") && mediaType.endsWith("+json")) ||
    false
  );
}

/**
 * Reads an outside provider's JSON answer without trusting its declared size.
 * `setActiveReader` hands out the open reader so a timeout can cancel it.
 */
export async function readLimitedJson(
  response: Response,
  failure: (code: LimitedJsonFailure) => Error,
  setActiveReader?: (
    reader: ReadableStreamDefaultReader<Uint8Array> | undefined,
  ) => void,
): Promise<unknown> {
  if (!isJsonContentType(response.headers.get("content-type"))) {
    void response.body?.cancel().catch(() => undefined);
    throw failure("INVALID_PROVIDER_CONTENT_TYPE");
  }
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_PROVIDER_RESPONSE_BYTES) {
    void response.body?.cancel().catch(() => undefined);
    throw failure("PROVIDER_RESPONSE_TOO_LARGE");
  }
  if (!response.body) throw failure("INVALID_PROVIDER_JSON");

  const reader = response.body.getReader();
  setActiveReader?.(reader);
  const chunks: Uint8Array[] = [];
  let totalLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalLength += value.byteLength;
      if (totalLength > MAX_PROVIDER_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw failure("PROVIDER_RESPONSE_TOO_LARGE");
      }
      chunks.push(value);
    }
  } finally {
    setActiveReader?.(undefined);
    reader.releaseLock();
  }

  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
  } catch {
    throw failure("INVALID_PROVIDER_JSON");
  }
}
