import { handle, readJson } from "@/app/api/handler";
import { dataResponse } from "@/lib/api-response";
import {
  builtInNamesInputSchema,
  categoryManagementService,
} from "@/services/category-management-service";

/**
 * Renames built-in categories that still carry the other language's default
 * name to `locale`'s name. Returns how many were renamed and skipped (target
 * name already taken), plus the updated categories and merchant rules.
 */
export function POST(request: Request) {
  return handle(request, async (user) => {
    const { locale } = builtInNamesInputSchema.parse(await readJson(request));
    return dataResponse(categoryManagementService.applyBuiltInNames(user.id, locale));
  });
}
