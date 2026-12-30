import { spawnSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";

import {
  configuredMirrorDir,
  defaultMirrorRoot,
  type FileEntry,
  listLocalLogFiles,
  parseLogFileName,
  sortLogFiles,
} from "./log-files";

const REMOTE_CAPTURE_LOG_DIR =
  "/sdcard/Android/data/com.zowl.mobile/files/capture-log";

// Size and name from `ls -l`, with an ISO date or an older "Nov 17 09:46" one between them.
const LISTING_PATTERN =
  /^-\S+\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(?:\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?|[A-Z][a-z]{2}\s+\d+\s+\S+)\s+(.+)$/u;

export function parseAdbDevices(output: string): string[] {
  return output.split("\n").flatMap((line) => {
    const [serial, state] = line.trim().split(/\s+/u);
    return state === "device" ? [serial] : [];
  });
}

export function parseRemoteListing(output: string): FileEntry[] {
  return sortLogFiles(
    output.split("\n").flatMap((line) => {
      const match = LISTING_PATTERN.exec(line.trim());
      if (!match) return [];
      const name = path.posix.basename(match[2]);
      return parseLogFileName(name) ? [{ name, size: Number(match[1]) }] : [];
    }),
  );
}

export function planPull(
  remote: FileEntry[],
  local: FileEntry[],
): { pull: string[]; deleteLocal: string[]; keepLocal: string[] } {
  const remoteNames = new Set(remote.map((entry) => entry.name));
  const localSizes = new Map(local.map((entry) => [entry.name, entry.size]));
  // Once the phone has the compressed twin, a plain .log is stale on either side.
  const isStale = (name: string) => remoteNames.has(`${name}.gz`);

  const pull = remote
    .filter(({ name, size }) => {
      const parsed = parseLogFileName(name);
      if (!parsed) return false;
      return parsed.compressed ? localSizes.get(name) !== size : !isStale(name);
    })
    .map((entry) => entry.name);
  const localNames = [...localSizes.keys()].filter(parseLogFileName);
  return {
    pull,
    deleteLocal: localNames.filter(isStale),
    keepLocal: localNames.filter((name) => !isStale(name) && !pull.includes(name)),
  };
}

function runAdb(args: string[]): string {
  const result = spawnSync("adb", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error(`adb ${args.join(" ")} failed${detail ? `: ${detail}` : ""}`);
  }
  return result.stdout;
}

function findSerial(): string {
  const devices = parseAdbDevices(runAdb(["devices"]));
  if (devices.length === 0) {
    throw new Error(
      "No online adb device found. Connect a phone via USB or wireless debugging, or pass --serial.",
    );
  }
  if (devices.length > 1) {
    throw new Error(
      `Multiple adb devices connected (${devices.join(", ")}). Pass --serial <id>.`,
    );
  }
  return devices[0];
}

function modelDirName(rawModel: string): string {
  const cleaned = rawModel
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  return cleaned || "unknown";
}

export function pullLogs(options: { serial?: string; out?: string }): void {
  const serial = options.serial ?? findSerial();
  const adb = (...args: string[]) => runAdb(["-s", serial, ...args]);
  const outDir =
    configuredMirrorDir(options.out) ??
    path.join(
      defaultMirrorRoot(),
      modelDirName(adb("shell", "getprop", "ro.product.model")),
    );

  let listing: string;
  try {
    listing = adb("shell", `ls -l '${REMOTE_CAPTURE_LOG_DIR}/'`);
  } catch (error: unknown) {
    if (String(error).includes("No such file or directory")) {
      console.log(`Remote directory not found yet: ${REMOTE_CAPTURE_LOG_DIR}`);
      return;
    }
    throw error;
  }

  mkdirSync(outDir, { recursive: true });
  const plan = planPull(parseRemoteListing(listing), listLocalLogFiles(outDir));

  for (const name of plan.pull) {
    const tmpPath = path.join(outDir, `.${name}.pull.tmp`);
    try {
      adb("pull", `${REMOTE_CAPTURE_LOG_DIR}/${name}`, tmpPath);
      renameSync(tmpPath, path.join(outDir, name));
    } finally {
      rmSync(tmpPath, { force: true });
    }
  }
  for (const name of plan.deleteLocal) {
    rmSync(path.join(outDir, name), { force: true });
  }

  const totalBytes = listLocalLogFiles(outDir).reduce((sum, entry) => sum + entry.size, 0);
  console.log(
    `Pulled ${plan.pull.length}, kept ${plan.keepLocal.length}` +
      `${plan.deleteLocal.length > 0 ? `, replaced ${plan.deleteLocal.length}` : ""}` +
      `, total ${totalBytes} bytes (${outDir})`,
  );
}
