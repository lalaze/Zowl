export type DatetimeLocalPrecision = "minutes" | "seconds";

export function toDatetimeLocal(
  value: string | null | undefined,
  precision: DatetimeLocalPrecision = "seconds",
): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const adjusted = new Date(
    date.getTime() - date.getTimezoneOffset() * 60_000,
  );
  return adjusted.toISOString().slice(0, precision === "minutes" ? 16 : 19);
}

/**
 * The instant a minute-precision input stands for. An input still showing the
 * saved time keeps its seconds: duplicate checks compare times to the second.
 */
export function fromDatetimeLocal(value: string, saved?: string): string {
  return saved && toDatetimeLocal(saved, "minutes") === value
    ? saved
    : new Date(value).toISOString();
}

export function localDayOfMonth(now: Date, timeZone: string): number {
  return Number(
    new Intl.DateTimeFormat("en-US", {
      day: "numeric",
      timeZone,
    }).format(now),
  );
}
