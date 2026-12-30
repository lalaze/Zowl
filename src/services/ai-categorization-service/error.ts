import { ServiceError } from "@/services/error";

export class AiCategorizationError extends ServiceError {
  constructor(
    code: string,
    message: string,
    status = 502,
    readonly providerStatus?: number,
  ) {
    super(code, message, status);
    this.name = "AiCategorizationError";
  }
}
