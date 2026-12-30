import { handle } from "@/app/api/handler";
import { localizedDataResponse } from "@/lib/api-response";
import { getLocale } from "@/lib/i18n/server";
import { localizeServerMessage } from "@/lib/i18n/server-messages";
import { statisticsService } from "@/services/statistics-service";

export function GET(request: Request) {
  return handle(request, async (user) => {
    const params = new URL(request.url).searchParams;
    const overview = statisticsService.overview({
      userId: user.id,
      month: params.get("month") ?? "",
      timeZone: user.timezone,
      currency: params.get("currency") ?? "CNY",
    });
    const locale = await getLocale();
    // Monthly trend labels are localized by localizedDataResponse; the
    // placeholder name of the uncategorized slice is server copy too.
    return localizedDataResponse({
      ...overview,
      categoryDistribution: overview.categoryDistribution.map((entry) =>
        entry.categoryId === null
          ? { ...entry, name: localizeServerMessage(entry.name, locale) }
          : entry,
      ),
    });
  }, { rethrowUnexpected: true });
}
