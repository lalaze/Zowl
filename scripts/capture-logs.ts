import { parseArgs, type ParseArgsConfig } from "node:util";

import { scanMirror } from "./capture-logs/analysis";
import { findMirrorDir, writeLastReviewed } from "./capture-logs/log-files";
import { pullLogs } from "./capture-logs/pull";
import { formatScanReport } from "./capture-logs/report";

const USAGE = `Usage: npx tsx scripts/capture-logs.ts <command> [options]

Commands:
  pull [--serial <adb serial>] [--out <dir>]
      Sync on-device capture logs to a local mirror directory.
  scan [--dir <mirror>] [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--gap-seconds 180] [--json]
      Scan mirrored logs for suspicious uncaptured payment flows and daily summaries.
  mark-reviewed <YYYY-MM-DD> [--dir <mirror>]
      Record the last reviewed date in <mirror>/last-reviewed.

Environment:
  ZOWL_CAPTURE_LOG_DIR   Default mirror directory (otherwise ~/.zowl/capture-logs/<model>).`;

function parseOptions<T extends ParseArgsConfig>(config: T) {
  const parsed = parseArgs(config);
  for (const [name, value] of Object.entries(parsed.values)) {
    // parseArgs takes an unset shell variable in quotes for a value.
    if (value === "") throw new Error(`--${name} requires a value`);
  }
  return parsed;
}

function main(argv: string[]): void {
  const [command, ...args] = argv;
  if (
    argv.length === 0 ||
    command === "help" ||
    argv.includes("--help") ||
    argv.includes("-h")
  ) {
    console.log(USAGE);
  } else if (command === "pull") {
    const { values } = parseOptions({
      args,
      options: { serial: { type: "string" }, out: { type: "string" } },
    });
    pullLogs(values);
  } else if (command === "scan") {
    const { values } = parseOptions({
      args,
      options: {
        dir: { type: "string" },
        since: { type: "string" },
        until: { type: "string" },
        "gap-seconds": { type: "string" },
        json: { type: "boolean" },
      },
    });
    const gap = values["gap-seconds"];
    const result = scanMirror({
      dir: findMirrorDir(values.dir),
      since: values.since,
      until: values.until,
      gapSeconds: gap === undefined ? undefined : Number(gap),
    });
    process.stdout.write(
      values.json ? `${JSON.stringify(result, null, 2)}\n` : formatScanReport(result),
    );
  } else if (command === "mark-reviewed") {
    const { values, positionals } = parseOptions({
      args,
      options: { dir: { type: "string" } },
      allowPositionals: true,
    });
    const [date, extra] = positionals;
    if (!date) throw new Error("mark-reviewed requires a YYYY-MM-DD date");
    if (extra !== undefined) {
      throw new Error(`Unknown argument for mark-reviewed: ${extra}`);
    }
    const mirrorDir = findMirrorDir(values.dir);
    writeLastReviewed(mirrorDir, date);
    console.log(`Marked ${date} as reviewed in ${mirrorDir}`);
  } else {
    throw new Error(`Unknown command: ${command}\n\n${USAGE}`);
  }
}

try {
  main(process.argv.slice(2));
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
