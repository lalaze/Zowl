import { zonedDateTimeToUtc } from "@/services/statistics-service/time-range";

type Schedule = { dayOfMonth: number; monthOfYear: number | null };

export function calendarDate(now: Date, timeZone: string) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone }).format(now);
}

export function localTime(date: string, timeZone: string, hour = 0) {
  const [year, month, day] = date.split("-").map(Number);
  return zonedDateTimeToUtc({ year, month, day, hour }, timeZone).toISOString();
}

export function shiftDay(date: string, offset: number) {
  const day = new Date(date);
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, 10);
}

export function firstDue(schedule: Schedule, from: string) {
  const [year, month] = from.split("-").map(Number);
  function clamped(offset: number) {
    const end = new Date(Date.UTC(year, (schedule.monthOfYear ?? month) + offset, 0));
    end.setUTCDate(Math.min(schedule.dayOfMonth, end.getUTCDate()));
    return end.toISOString().slice(0, 10);
  }
  const current = clamped(0);
  return current >= from ? current : clamped(schedule.monthOfYear ? 12 : 1);
}
