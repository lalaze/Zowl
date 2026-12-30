/** A failure that API routes answer with its own status, code and message. */
export class ServiceError extends Error {
  /** Sent as the Retry-After header. */
  readonly retryAfterSeconds?: number;
  /** The recurring occurrence as it now stands, for a client that acted on a stale one. */
  readonly occurrence?: unknown;

  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
