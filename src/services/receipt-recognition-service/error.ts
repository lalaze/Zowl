import { ServiceError } from "@/services/error";

export class ReceiptRecognitionError extends ServiceError {
  constructor(
    code: string,
    message: string,
    status = 422,
    readonly providerStatus?: number,
  ) {
    super(code, message, status);
    this.name = "ReceiptRecognitionError";
  }
}
