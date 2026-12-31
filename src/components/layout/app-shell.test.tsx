// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AppShell } from "./app-shell";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => router,
}));

const setHidden = (hidden: boolean) =>
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
beforeEach(() => setHidden(false));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  router.refresh.mockClear();
});

it.each([
  ["Asia/Shanghai", "2026-12-31T15:59:59Z", 24],
  ["America/New_York", "2027-03-14T04:59:59Z", 23],
  ["America/New_York", "2027-11-07T03:59:59Z", 25],
] as const)("refreshes server data at consecutive ledger midnights in %s from %s", (timezone, start, hours) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(start));
  const user = { id: "a", displayName: "A", email: "a@example.com", role: "member", avatarPreset: "cat", timezone } as const;
  render(<AppShell user={user}>Home</AppShell>);

  act(() => vi.advanceTimersByTime(999));
  expect(router.refresh).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1));
  expect(router.refresh).toHaveBeenCalledTimes(1);
  act(() => vi.advanceTimersByTime(hours * 3_600_000 - 1));
  expect(router.refresh).toHaveBeenCalledTimes(1);
  act(() => vi.advanceTimersByTime(1));
  expect(router.refresh).toHaveBeenCalledTimes(2);
});

it("waits until a hidden page is shown, and catches up when the window is focused after sleep", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-31T15:59:00Z"));
  const user = { id: "a", displayName: "A", email: "a@example.com", role: "member", avatarPreset: "cat", timezone: "Asia/Shanghai" } as const;
  render(<AppShell user={user}>Home</AppShell>);

  // A refresh sent in the background can fail unseen, and the day would count as handled.
  setHidden(true);
  act(() => vi.advanceTimersByTime(120_000));
  expect(router.refresh).not.toHaveBeenCalled();
  setHidden(false);
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  expect(router.refresh).toHaveBeenCalledTimes(1);

  // Sleep moves the clock but not the timer, and the page never stops being visible.
  vi.setSystemTime(new Date("2027-01-02T01:00:00Z"));
  act(() => void window.dispatchEvent(new Event("focus")));
  expect(router.refresh).toHaveBeenCalledTimes(2);
});
