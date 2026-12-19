export function captureChanged(): never {
  throw new NotificationCaptureServiceError(
    "CAPTURE_CHANGED",
    "This payment changed. Review it again before posting",
    409,
  );
}

export class NotificationCaptureServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "NotificationCaptureServiceError";
  }
}
