import { ServiceError } from "@/services/error";

export function captureChanged(): never {
  throw new NotificationCaptureServiceError(
    "CAPTURE_CHANGED",
    "This payment changed. Review it again before posting",
    409,
  );
}

export class NotificationCaptureServiceError extends ServiceError {
  constructor(
    code: string,
    message: string,
    status: number,
  ) {
    super(code, message, status);
    this.name = "NotificationCaptureServiceError";
  }
}
