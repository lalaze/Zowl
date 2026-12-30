import { ServiceError } from "@/services/error";

export class LedgerTransactionError extends ServiceError {
  constructor(
    code: string,
    message: string,
    status: number,
  ) {
    super(code, message, status);
    this.name = "LedgerTransactionError";
  }
}
