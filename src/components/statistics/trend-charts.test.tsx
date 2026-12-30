// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { DailyTrendChart } from "./daily-trend-chart";
import { MonthlyTrendChart } from "./monthly-trend-chart";

const flow = {
  incomeMinor: 200_000,
  grossExpenseMinor: 90_000,
  refundMinor: 10_000,
  netExpenseMinor: 80_000,
  transferMinor: 0,
  balanceMinor: 120_000,
  expenseCount: 2,
  refundCount: 1,
  incomeCount: 1,
  transferCount: 0,
  transactionCount: 4,
};

beforeEach(() => {
  // Recharts draws nothing until its container reports a size.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 600, 300),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe() {
        this.callback(
          [{ contentRect: { width: 600, height: 300 } } as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        );
      }
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  [
    "daily",
    <DailyTrendChart
      key="daily"
      currency="CNY"
      data={["07-01", "07-02"].map((label) => ({ ...flow, date: `2026-${label}`, label }))}
    />,
    "07-01",
  ],
  [
    "monthly",
    <MonthlyTrendChart
      key="monthly"
      currency="CNY"
      data={["2026-06", "2026-07"].map((month) => ({ ...flow, month, label: month }))}
    />,
    "June 2026",
  ],
])("draws the %s grid, money axis and tooltip", async (_, chart, tooltipLabel) => {
  const { container } = render(chart);

  const gridLines = container.querySelectorAll(".recharts-cartesian-grid-horizontal line");
  expect(gridLines.length).toBeGreaterThan(1);
  expect(gridLines[0]).toHaveAttribute("stroke-dasharray", "3 4");
  expect(container.querySelector(".recharts-cartesian-grid-vertical")).toBeNull();
  expect(
    [...container.querySelectorAll(".recharts-yAxis-tick-labels text")].map(
      (tick) => tick.textContent,
    ),
  ).toContain("2K");

  fireEvent.mouseMove(container.querySelector(".recharts-wrapper")!, {
    clientX: 150,
    clientY: 150,
  });
  const tooltip = container.querySelector(".recharts-default-tooltip")!;
  await waitFor(() => expect(tooltip).toHaveTextContent(tooltipLabel));
  expect(tooltip).toHaveTextContent(/Net spending : \D*800\.00/u);
  expect(tooltip).toHaveTextContent(/Income : \D*2,000\.00/u);
  expect(tooltip).toHaveStyle({ borderRadius: "14px", fontSize: "12px" });
  expect(screen.getByRole("img")).toBeVisible();
});
