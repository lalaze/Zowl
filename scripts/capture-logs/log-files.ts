import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const LAST_REVIEWED_FILE = "last-reviewed";
const DAY_MS = 86_400_000;

const LOG_FILE_NAME_PATTERN =
  /^(\d{4}-\d{2}-\d{2})(?:\.([2-9]\d*|1\d+))?\.log(\.gz)?$/u;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

export interface FileEntry {
  name: string;
  size: number;
}

export function isValidDate(value: string): boolean {
  // An impossible day such as 02-30 either has no JSON form or rolls over to another date.
  return DATE_PATTERN.test(value) && Boolean(new Date(value).toJSON()?.startsWith(value));
}

export function subtractDays(day: string, days: number): string {
  return new Date(Date.parse(day) - days * DAY_MS).toISOString().slice(0, 10);
}

export function parseLogFileName(
  name: string,
): { day: string; part: number; compressed: boolean } | null {
  const match = LOG_FILE_NAME_PATTERN.exec(name);
  if (!match || !isValidDate(match[1])) return null;
  return { day: match[1], part: Number(match[2] ?? 1), compressed: Boolean(match[3]) };
}

/** Oldest first. Every name must already be a valid log file name. */
export function sortLogFiles(entries: FileEntry[]): FileEntry[] {
  return entries.sort((left, right) => {
    const a = parseLogFileName(left.name)!;
    const b = parseLogFileName(right.name)!;
    return (
      a.day.localeCompare(b.day) ||
      a.part - b.part ||
      Number(a.compressed) - Number(b.compressed)
    );
  });
}

export function listLocalLogFiles(mirrorDir: string): FileEntry[] {
  let names: string[];
  try {
    names = readdirSync(mirrorDir);
  } catch {
    return [];
  }
  return sortLogFiles(
    names.filter(parseLogFileName).flatMap((name) => {
      const info = statSync(path.join(mirrorDir, name), { throwIfNoEntry: false });
      return info?.isFile() ? [{ name, size: info.size }] : [];
    }),
  );
}

export function readLastReviewed(mirrorDir: string): string | null {
  try {
    const raw = readFileSync(path.join(mirrorDir, LAST_REVIEWED_FILE), "utf8").trim();
    return isValidDate(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function writeLastReviewed(mirrorDir: string, date: string): void {
  if (!isValidDate(date)) {
    throw new Error(`Invalid date (expected YYYY-MM-DD): ${date}`);
  }
  mkdirSync(mirrorDir, { recursive: true });
  writeFileSync(path.join(mirrorDir, LAST_REVIEWED_FILE), `${date}\n`, "utf8");
}

export function defaultMirrorRoot(): string {
  return path.join(os.homedir(), ".zowl", "capture-logs");
}

/** The directory named by the option or the environment, if either is set. */
export function configuredMirrorDir(explicitDir?: string): string | undefined {
  const dir = explicitDir ?? process.env.ZOWL_CAPTURE_LOG_DIR?.trim();
  return dir ? path.resolve(dir) : undefined;
}

export function findMirrorDir(explicitDir?: string): string {
  const configured = configuredMirrorDir(explicitDir);
  if (configured) return configured;
  const root = defaultMirrorRoot();
  let subdirs: string[] = [];
  try {
    subdirs = readdirSync(root).filter((name) =>
      statSync(path.join(root, name), { throwIfNoEntry: false })?.isDirectory(),
    );
  } catch {
    // Root does not exist yet.
  }
  if (subdirs.length > 1) {
    throw new Error(
      `Multiple mirror directories found under ${root} (${subdirs.join(", ")}). Pass --dir or set ZOWL_CAPTURE_LOG_DIR.`,
    );
  }
  if (subdirs.length === 0) {
    throw new Error(
      `No capture-log mirror directory found. Run "pull" first, pass --dir, or set ZOWL_CAPTURE_LOG_DIR.`,
    );
  }
  return path.join(root, subdirs[0]);
}
