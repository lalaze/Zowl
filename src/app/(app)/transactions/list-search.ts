export type TransactionsSearchParams = Record<string, string | string[] | undefined>;

export function listSearch(query: TransactionsSearchParams) {
  const params = new URLSearchParams();
  for (const key of ["dateFrom", "dateTo", "categoryId", "currency", "source", "type", "keyword", "limit", "page", "after", "before"]) {
    const value = query[key];
    if (typeof value === "string" && value) params.set(key, value);
  }
  return params.size ? `?${params}` : "";
}
