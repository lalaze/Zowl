import { zonedDateTimeToUtc } from "@/services/statistics-service/time-range";

export type DatetimeLocalPrecision = "minutes" | "seconds";

export function toDatetimeLocal(
  value: string | null | undefined,
  precision: DatetimeLocalPrecision = "seconds",
  timeZone?: string,
): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: precision === "seconds" ? "2-digit" : undefined,
    hourCycle: "h23",
  }).format(date).replace(" ", "T");
}

/**
 * The instant a minute-precision input stands for. An input still showing the
 * saved time keeps its seconds: duplicate checks compare times to the second.
 */
export function fromDatetimeLocal(value: string, saved?: string | null, timeZone?: string): string {
  const precision = value.length === 16 ? "minutes" : "seconds";
  if (saved && toDatetimeLocal(saved, precision, timeZone) === value) return saved;
  if (!timeZone) return new Date(value).toISOString();
  const [year, month, day, hour, minute, second] = value.split(/[-T:]/u).map(Number);
  return zonedDateTimeToUtc({ year, month, day, hour, minute, second }, timeZone).toISOString();
}

export function localDayOfMonth(now: Date, timeZone: string): number {
  return Number(
    new Intl.DateTimeFormat("en-US", {
      day: "numeric",
      timeZone,
    }).format(now),
  );
}
