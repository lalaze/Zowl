import { expect, it } from "vitest";
import { calendarDate, firstDue, localTime } from "./calendar";

it("clamps without losing the scheduled day", () => {
  const monthly = { dayOfMonth: 31, monthOfYear: null };
  expect(firstDue(monthly, "2028-02-01")).toBe("2028-02-29");
  expect(firstDue(monthly, "2028-03-01")).toBe("2028-03-31");
  expect(firstDue(monthly, "2027-02-01")).toBe("2027-02-28");
  const yearly = { dayOfMonth: 29, monthOfYear: 2 };
  expect(firstDue(yearly, "2026-03-01")).toBe("2027-02-28");
  expect(firstDue(yearly, "2027-03-01")).toBe("2028-02-29");
});

it("uses the ledger timezone across midnight and daylight saving", () => {
  expect(calendarDate(new Date("2027-03-01T16:01Z"), "Asia/Shanghai")).toBe("2027-03-02");
  expect(localTime("2027-03-14", "America/New_York", 12)).toBe("2027-03-14T16:00:00.000Z");
});

it("starts a day at its first moment when clocks skip midnight", () => {
  expect(localTime("2026-09-06", "America/Santiago")).toBe("2026-09-06T04:00:00.000Z");
  expect(localTime("2026-03-08", "America/Havana")).toBe("2026-03-08T05:00:00.000Z");
  expect(localTime("2026-04-24", "Africa/Cairo")).toBe("2026-04-23T22:00:00.000Z");
});
