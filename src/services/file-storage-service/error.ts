import { ServiceError } from "@/services/error";

export class FileStorageError extends ServiceError {
  constructor(
    code: string,
    message: string,
    status = 422,
  ) {
    super(code, message, status);
    this.name = "FileStorageError";
  }
}
