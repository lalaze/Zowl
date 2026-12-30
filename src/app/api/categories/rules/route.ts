import { handle } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import { categoryManagementService } from "@/services/category-management-service";

export function GET(request: Request) {
  return handle(
    request,
    (user) => dataResponse(categoryManagementService.listMerchantRules(user.id)),
    { rethrowUnexpected: true },
  );
}
