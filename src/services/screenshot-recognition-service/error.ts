import { ServiceError } from "@/services/error";

export class ScreenshotRecognitionServiceError extends ServiceError {
  constructor(
    code: string,
    message: string,
    status = 400,
  ) {
    super(code, message, status);
    this.name = "ScreenshotRecognitionServiceError";
  }
}
