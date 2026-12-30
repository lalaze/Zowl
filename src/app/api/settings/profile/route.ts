import { handle, readJson } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import {
  accountSettingsService,
  profileSettingsInputSchema,
} from "@/services/category-management-service/account-settings";

export function PATCH(request: Request) {
  return handle(request, async (user) => {
    const input = profileSettingsInputSchema.parse(await readJson(request));
    return dataResponse(accountSettingsService.updateProfile(user.id, input));
  });
}
