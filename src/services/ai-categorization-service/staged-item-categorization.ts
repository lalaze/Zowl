import type { ZodType } from "zod";

import type { Database } from "@/db/client";
import { defaultLocale, type Locale } from "@/lib/i18n/locale";
import { createAiCategoryEnrichmentService } from "@/services/ai-categorization-service/enrichment";
import {
  isAiCategorySuggestionCurrent,
  isAiCategorySuggestionStale,
} from "@/services/ai-categorization-service/suggestion-lifecycle";
import type {
  AiCategorizationRuntimeResolver,
  AiCategoryInput,
  StoredAiCategorySuggestion,
} from "@/services/ai-categorization-service/types";
import { createCategorizationService } from "@/services/categorization-service";
import { getDefaultCategory } from "@/services/categorization-service/default-category";

type StagedItem = { id: string; decision: string; normalizedData: unknown };

type StagedData = Omit<AiCategoryInput, "itemRef" | "type"> & {
  type: AiCategoryInput["type"] | null;
  categoryId: string | null;
  categorySuggestion?: StoredAiCategorySuggestion;
};

/** `parentId` is the import batch or recognition job the items belong to. */
export type StagedItemAdapter<
  Item extends StagedItem,
  Data extends StagedData,
> = {
  ServiceError: new (code: string, message: string, status: number) => Error;
  schema: ZodType<Data>;
  assertReviewing(userId: string, parentId: string): void;
  isReviewing(userId: string, parentId: string): boolean;
  /** In display order, which decides who gets into a limited provider batch. */
  listItems(userId: string, parentId: string): Item[];
  /** Throws the service's own not-found error. */
  requireItem(userId: string, parentId: string, itemId: string): Item;
  saveData(userId: string, parentId: string, itemId: string, data: Data): void;
  isClassifiable(item: Item): boolean;
  /** The category was already chosen by something better than the fallback. */
  isResolved?(userId: string, data: Data): boolean;
  withCategory(data: Data, category: { id: string; name: string }): Data;
};

function categoryInput(itemRef: string, data: StagedData): AiCategoryInput | null {
  return data.type
    ? {
        itemRef,
        type: data.type,
        source: data.source,
        merchantName: data.merchantName,
        description: data.description,
      }
    : null;
}

export function createStagedItemCategorization<
  Item extends StagedItem,
  Data extends StagedData,
>(
  database: Database,
  runtimeFor: AiCategorizationRuntimeResolver,
  adapter: StagedItemAdapter<Item, Data>,
) {
  const categorization = createCategorizationService(database);

  function parse(item: Item | undefined) {
    return adapter.schema.safeParse(item?.normalizedData).data ?? null;
  }

  function listCandidates(
    userId: string,
    parentId: string,
    configurationFingerprint: string,
  ) {
    const otherCategory = getDefaultCategory(database, userId, "other");
    return adapter.listItems(userId, parentId).flatMap((item) => {
      if (!adapter.isClassifiable(item) || item.decision === "skip") return [];
      const data = parse(item);
      const input = data && categoryInput(item.id, data);
      if (!input || (!input.merchantName && !input.description)) return [];

      const staleSuggestion = isAiCategorySuggestionStale(
        data.categorySuggestion,
        configurationFingerprint,
      );
      if (
        !staleSuggestion &&
        (data.categorySuggestion ||
          (data.categoryId !== null && data.categoryId !== otherCategory?.id) ||
          adapter.isResolved?.(userId, data))
      ) {
        return [];
      }
      const localSuggestion = categorization.suggest({
        userId,
        type: input.type,
        merchantName: input.merchantName,
        description: input.description,
      });
      const resolvedByLocalRule =
        (localSuggestion.ruleSource === "merchant_rule" ||
          localSuggestion.ruleSource === "keyword") &&
        localSuggestion.categoryId === data.categoryId;
      return resolvedByLocalRule ? [] : [input];
    });
  }

  /** `locale`: the language AI reasons are written in (the requester's UI language). */
  async function classifyWithAi(
    userId: string,
    parentId: string,
    locale: Locale = defaultLocale,
  ) {
    adapter.assertReviewing(userId, parentId);
    const runtime = runtimeFor(userId);
    const { configurationFingerprint } = runtime;
    const pending = listCandidates(userId, parentId, configurationFingerprint);
    const classified = await createAiCategoryEnrichmentService(
      database,
      runtime,
    ).classify(userId, pending, locale);
    // The user can confirm while the model answers; posted items stay as they are.
    if (
      classified.failed ||
      !classified.enabled ||
      !adapter.isReviewing(userId, parentId)
    ) {
      return {
        enabled: classified.enabled,
        failed: classified.failed,
        errorCode: classified.errorCode,
        processed: 0,
        autoApplied: 0,
        needsReview: 0,
        remaining: pending.length,
      };
    }

    let processed = 0;
    let autoApplied = 0;
    const otherCategory = getDefaultCategory(database, userId, "other");
    // Read again: items can be edited or restaged while the model answers.
    const currentItems = new Map(
      adapter.listItems(userId, parentId).map((item) => [item.id, item]),
    );
    for (const { itemRef } of pending) {
      const suggestion = classified.suggestions.get(itemRef);
      const data = parse(currentItems.get(itemRef));
      const input = data && categoryInput(itemRef, data);
      if (!suggestion || !input) continue;
      const staleSuggestion = isAiCategorySuggestionStale(
        data.categorySuggestion,
        configurationFingerprint,
      );
      if (
        (data.categorySuggestion && !staleSuggestion) ||
        !isAiCategorySuggestionCurrent(suggestion, input, configurationFingerprint)
      ) {
        continue;
      }

      const applied = suggestion.status === "auto_applied";
      const category =
        applied && suggestion.categoryId && suggestion.categoryName
          ? { id: suggestion.categoryId, name: suggestion.categoryName }
          : staleSuggestion
            ? otherCategory
            : null;
      adapter.saveData(userId, parentId, itemRef, {
        ...(category ? adapter.withCategory(data, category) : data),
        categorySuggestion: suggestion,
      });
      processed += 1;
      if (applied) autoApplied += 1;
    }

    return {
      enabled: true,
      failed: false,
      errorCode: null,
      processed,
      autoApplied,
      needsReview: processed - autoApplied,
      remaining: listCandidates(userId, parentId, configurationFingerprint).length,
    };
  }

  function adoptAiCategorySuggestion(
    userId: string,
    parentId: string,
    itemId: string,
  ) {
    adapter.assertReviewing(userId, parentId);
    const item = adapter.requireItem(userId, parentId, itemId);
    const data = parse(item);
    const input = data && categoryInput(itemId, data);
    const suggestion = data?.categorySuggestion;
    if (!input || !suggestion?.categoryId || !suggestion.categoryName) {
      throw new adapter.ServiceError(
        "AI_SUGGESTION_NOT_AVAILABLE",
        "This transaction has no adoptable AI category suggestion",
        409,
      );
    }
    if (
      !isAiCategorySuggestionCurrent(
        suggestion,
        input,
        runtimeFor(userId).configurationFingerprint,
      )
    ) {
      throw new adapter.ServiceError(
        "AI_SUGGESTION_STALE",
        "Transaction changed. Request a new AI category suggestion",
        409,
      );
    }
    const normalizedData = {
      ...adapter.withCategory(data, {
        id: suggestion.categoryId,
        name: suggestion.categoryName,
      }),
      categorySuggestion: { ...suggestion, status: "adopted" as const },
    };
    adapter.saveData(userId, parentId, itemId, normalizedData);
    return { ...item, normalizedData };
  }

  function invalidateStaleSuggestions(
    userId: string,
    parentId: string,
    configurationFingerprint: string,
  ) {
    const items = adapter.listItems(userId, parentId);
    const staleData = new Map(
      items.flatMap((item) => {
        const data = parse(item);
        return data &&
          isAiCategorySuggestionStale(
            data.categorySuggestion,
            configurationFingerprint,
          )
          ? [[item.id, data] as const]
          : [];
      }),
    );
    if (!staleData.size) return items;

    const otherCategory = getDefaultCategory(database, userId, "other");
    if (!otherCategory) {
      throw new adapter.ServiceError(
        "CATEGORY_NOT_FOUND",
        "Missing Other category; cannot invalidate old AI suggestions",
        409,
      );
    }
    return items.map((item) => {
      const data = staleData.get(item.id);
      if (!data) return item;
      const normalizedData = adapter.withCategory(data, otherCategory);
      delete normalizedData.categorySuggestion;
      adapter.saveData(userId, parentId, item.id, normalizedData);
      return { ...item, normalizedData };
    });
  }

  return {
    classifyWithAi,
    adoptAiCategorySuggestion,
    invalidateStaleSuggestions,
  };
}
