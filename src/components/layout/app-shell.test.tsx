// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { AppShell } from "./app-shell";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => router,
}));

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
