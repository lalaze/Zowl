import type { ScanResult } from "./analysis";

function formatDay(day: ScanResult["days"][number]): string[] {
  return [
    `  ${day.day}: captured=${day.capturedCount}, suspicious=${day.suspiciousFlowCount}`,
    ...day.processStarts.map(
      (start) =>
        `    process start: ${start.timestamp} version=${start.version} (${start.lineRef})`,
    ),
    ...day.previousProcessExits.map((exit) => {
      const description = exit.description ? ` description=${exit.description}` : "";
      return `    previous exit: ${exit.timestamp} reason=${exit.reason}${description} (${exit.lineRef})`;
    }),
    ...day.serviceDownGaps.map((gap) => {
      const end = gap.end
        ? `${gap.end} (${gap.durationSeconds}s, ${gap.startEvent} -> ${gap.endEvent})`
        : `ongoing (${gap.startEvent})`;
      return `    service down:  ${gap.start} -> ${end}`;
    }),
  ];
}

function formatFlow(flow: ScanResult["suspiciousFlows"][number], index: number): string[] {
  return [
    `[${index + 1}] ${flow.strong ? "STRONG " : "       "}${flow.start} .. ${flow.end}`,
    `    platforms: ${flow.platforms.join(", ") || "(unknown)"}`,
    `    signals:   ${flow.signals.map(({ id, count }) => `${id}(${count})`).join(", ")}`,
    `    classes:   ${flow.windowClasses.join(" -> ") || "(none)"}`,
    `    lines:     ${flow.startRef} .. ${flow.endRef}`,
  ];
}

export function formatScanReport(result: ScanResult): string {
  const { days, suspiciousFlows } = result;
  const strongCount = suspiciousFlows.filter((flow) => flow.strong).length;
  const lines = [
    `Scan range: ${result.since ?? "(none)"} .. ${result.until ?? "(none)"} (gap: ${result.gapSeconds}s, files: ${result.filesScanned.length})`,
    `Suspicious flows: ${suspiciousFlows.length}${strongCount > 0 ? ` (${strongCount} strong)` : ""}`,
  ];
  if (days.length > 0) {
    lines.push("", "Daily summary:", ...days.flatMap(formatDay));
  }
  if (suspiciousFlows.length > 0) {
    lines.push("", "Suspicious flows:", ...suspiciousFlows.flatMap(formatFlow));
  }
  return `${lines.join("\n")}\n`;
}
