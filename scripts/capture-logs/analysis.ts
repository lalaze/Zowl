import { readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import {
  isValidDate,
  listLocalLogFiles,
  parseLogFileName,
  readLastReviewed,
  subtractDays,
} from "./log-files";

const LOG_LINE_PATTERN =
  /^(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{3}) (.*)$/u;

interface LogEntry {
  file: string;
  line: number;
  day: string;
  timestampMs: number;
  timestamp: string;
  message: string;
}

/** Log lines with no pause longer than the gap between them. */
type Flow = readonly LogEntry[];

interface PaymentSignal {
  id: string;
  /** A message pattern, or a count that needs the whole flow. */
  match: RegExp | ((flow: Flow) => number);
  strong?: boolean;
}

const UNCAPTURED_CASHIER = "uncaptured-cashier";

/** Signs of a payment, in the order the report lists them. */
const PAYMENT_SIGNALS: readonly PaymentSignal[] = [
  { id: "cashier-text", match: /^cashier-text /u },
  { id: "cashier-amount", match: /^cashier amount read /u },
  { id: "cashier-dialog", match: /^cashier dialog /u },
  { id: "cashier-closed", match: /^cashier closed with its overlay /u },
  { id: "order-page", match: /^order-page /u },
  { id: "payment-code", match: /^payment-code shown/u },
  {
    id: "missing-payment-reminder",
    match: /^payment left without a capture: reminder /u,
    strong: true,
  },
  {
    id: "payment-code-left",
    match: /^payment-code left without a capture/u,
    strong: true,
  },
  {
    // Only OCR parsers: they run on gated payment windows. Accessibility-text rejections
    // (page_window_changed, page_read_limit, ...) happen thousands of times a day while browsing.
    id: "rejected-ocr",
    match: /^rejected \S+ parser=\S+_ocr_v1 /u,
  },
  {
    // WeChat's mini-program cashier. Its own window may only ever report a framework class,
    // so the screens that open with it are the sign.
    id: "wechat-cashier",
    match: /^window-state wechat window=\S+ class=(?:WalletBrandUI|AppBrandTaskProxyUI)$/u,
  },
  { id: "wechat-dianping-return", match: countDianpingReturns },
  {
    // Shown for every Taobao checkout, also one that is then paid in WeChat.
    id: "taobao-cash-desk",
    match: /^window-state taobao window=\S+ class=CashDeskActivity$/u,
  },
  {
    // A WeChat window taken for a cashier or payment result.
    id: "payment-window-joined",
    match: /^payment window wechat window=\S+ joined by /u,
  },
  { id: "pinduoduo-panel", match: /(?:order-panel|paid-panel)/u },
  {
    // Pinduoduo hands the payment to WeChat's or Alipay's cashier.
    id: "pinduoduo-pay",
    match: /^window-state pinduoduo window=\S+ class=PayActivity$/u,
  },
  {
    // The shop says the order is paid; without a capture next to it nothing was recorded.
    // Also shown when an order is looked at again later.
    id: "paid-notice",
    match: /^page (?:pinduoduo|pupu) window=\S+ kind=paid-notice /u,
  },
  { id: "ocr-attempt", match: /^(?:ocr|screenshot) \S+ window=\S+ role=/u },
  { id: UNCAPTURED_CASHIER, match: countUncapturedCashiers },
  {
    id: "uncaptured-identity-check",
    match: countUncapturedIdentityChecks,
    strong: true,
  },
];

const PLATFORM_PATTERNS: readonly RegExp[] = [
  /^(?:window-state|look|ocr|screenshot|cashier-text|cashier dialog|cashier amount read|order-page|order-context|page|captured|rejected) ([a-z0-9_-]+)/u,
  /^cashier closed with its overlay ([a-z0-9_-]+):/u,
  /^([a-z0-9_-]+) (?:ready|source off|signed out|capture off)$/u,
];

const EMPTY_WECHAT_LOOK_PATTERN =
  /^look wechat window=\d+ class=unknown texts=0 partial=false$/u;
const WINDOW_CLASS_PATTERN = /^window-state \S+ window=\S+ class=(\S+)/u;
const CASHIER_WINDOW_PATTERN = /^cashier-text (\S+ window=\S+)/u;
const CASHIER_AMOUNT_PATTERN = /^cashier amount read (\S+)/u;
const IDENTITY_CHECK_PATTERN =
  /^window-state (\S+) window=\S+ class=FpFullViewCompatDialog$/u;
const PROCESS_START_VERSION_PATTERN =
  /^process start .*?\bversion=(\S+(?:\s+\(\d+\))?)/u;
const PREVIOUS_PROCESS_EXIT_PATTERN =
  /^previous process .*?\breason=(\S+)(?:.*?\bdescription=(.*))?$/u;

function isCaptured(entry: LogEntry): boolean {
  return /^captured \S/u.test(entry.message);
}

function lineRef(entry: LogEntry): string {
  return `${entry.file}:${entry.line}`;
}

/** What the pattern's first group matched, for each line it matches. */
function firstGroups(flow: Flow, pattern: RegExp): string[] {
  return flow.flatMap((entry) => pattern.exec(entry.message)?.[1] ?? []);
}

/**
 * Older builds only saw an empty WeChat window and the switch back to the shop.
 * A quick return is a review hint, never evidence that payment succeeded.
 */
function countDianpingReturns(flow: Flow): number {
  const looks = flow.filter((entry) => entry.message.startsWith("look wechat "));
  return looks.filter((look, index) => {
    const previous = looks[index - 1];
    if (!previous || !EMPTY_WECHAT_LOOK_PATTERN.test(previous.message)) return false;
    const elapsed = look.timestampMs - previous.timestampMs;
    return (
      elapsed >= 0 &&
      elapsed <= 15_000 &&
      look.message.endsWith(" active window belongs to com.dianping.v1")
    );
  }).length;
}

/** Cashier windows without a capture of their own, in a flow that captured something else. */
function countUncapturedCashiers(flow: Flow): number {
  if (!flow.some(isCaptured)) return 0;
  // Only a window that showed an amount was a payment; a cashier's intermediate
  // authentication window never shows one.
  const showedAmount = new Set<string>();
  const captured = new Set<string>();
  let active: string | undefined;
  for (const entry of flow) {
    const window = CASHIER_WINDOW_PATTERN.exec(entry.message)?.[1];
    if (window) {
      active = window;
      if (/\bamounts=0*[1-9]/u.test(entry.message)) showedAmount.add(window);
    } else if (active && isCaptured(entry)) {
      captured.add(active);
    }
  }
  return [...showedAmount].filter((window) => !captured.has(window)).length;
}

/**
 * Identity checks in an app that also showed a cashier amount, in either order: Alipay's own
 * cashier may ask for the fingerprint before it shows the amount it charges.
 */
function countUncapturedIdentityChecks(flow: Flow): number {
  // Any capture in the flow counts, since a payment can be handed to another app.
  if (flow.some(isCaptured)) return 0;
  const amountPlatforms = firstGroups(flow, CASHIER_AMOUNT_PATTERN);
  return firstGroups(flow, IDENTITY_CHECK_PATTERN).filter((platform) =>
    amountPlatforms.includes(platform),
  ).length;
}

function splitIntoFlows(entries: LogEntry[], gapSeconds: number): LogEntry[][] {
  const flows: LogEntry[][] = [];
  let previous: LogEntry | undefined;
  for (const entry of entries) {
    if (previous && entry.timestampMs - previous.timestampMs <= gapSeconds * 1000) {
      flows[flows.length - 1].push(entry);
    } else {
      flows.push([entry]);
    }
    previous = entry;
  }
  return flows;
}

/** The flow's summary when it looks like a payment nobody captured, otherwise null. */
function describeSuspiciousFlow(flow: Flow) {
  const found = PAYMENT_SIGNALS.map(({ id, match, strong }) => ({
    id,
    strong,
    count:
      match instanceof RegExp
        ? flow.filter((entry) => match.test(entry.message)).length
        : match(flow),
  })).filter((signal) => signal.count > 0);
  const suspicious = flow.some(isCaptured)
    ? found.some((signal) => signal.id === UNCAPTURED_CASHIER)
    : found.length > 0;
  if (!suspicious) return null;

  const first = flow[0];
  const last = flow[flow.length - 1];
  const platforms = flow.flatMap(
    (entry) => PLATFORM_PATTERNS.flatMap((pattern) => firstGroups([entry], pattern))[0] ?? [],
  );
  return {
    strong: found.some((signal) => signal.strong),
    start: first.timestamp,
    end: last.timestamp,
    startRef: lineRef(first),
    endRef: lineRef(last),
    day: first.day,
    lineCount: flow.length,
    platforms: [...new Set(platforms)],
    signals: found.map(({ id, count }) => ({ id, count })),
    windowClasses: [...new Set(firstGroups(flow, WINDOW_CLASS_PATTERN))],
  };
}

/** Each stretch without the service: the line it stopped at and the one it came back with. */
function findOutages(entries: LogEntry[]): { down: LogEntry; up: LogEntry | null }[] {
  const outages: { down: LogEntry; up: LogEntry | null }[] = [];
  let down: LogEntry | null = null;
  for (const entry of entries) {
    if (/^service (?:unbound|destroyed)$/u.test(entry.message)) {
      down ??= entry;
    } else if (down && /^(?:service connected$|process start )/u.test(entry.message)) {
      outages.push({ down, up: entry });
      down = null;
    }
  }
  if (down) outages.push({ down, up: null });
  return outages;
}

function describeOutage({ down, up }: { down: LogEntry; up: LogEntry | null }) {
  return {
    start: down.timestamp,
    end: up && up.timestamp,
    durationSeconds:
      up && Math.max(0, Math.round((up.timestampMs - down.timestampMs) / 1000)),
    startEvent: down.message,
    endEvent: up && (up.message.startsWith("process start ") ? "process start" : up.message),
    startRef: lineRef(down),
    endRef: up && lineRef(up),
  };
}

function analyzeEntries(entries: LogEntry[], gapSeconds: number) {
  const suspiciousFlows = splitIntoFlows(entries, gapSeconds).flatMap(
    (flow) => describeSuspiciousFlow(flow) ?? [],
  );
  const outages = findOutages(entries);
  const days = [...Map.groupBy(entries, (entry) => entry.day)].map(([day, dayEntries]) => ({
    day,
    capturedCount: dayEntries.filter(isCaptured).length,
    suspiciousFlowCount: suspiciousFlows.filter((flow) => flow.day === day).length,
    processStarts: dayEntries.flatMap((entry) => {
      const version = PROCESS_START_VERSION_PATTERN.exec(entry.message)?.[1];
      return version
        ? [{ timestamp: entry.timestamp, version, lineRef: lineRef(entry) }]
        : [];
    }),
    previousProcessExits: dayEntries.flatMap((entry) => {
      const match = PREVIOUS_PROCESS_EXIT_PATTERN.exec(entry.message);
      if (!match) return [];
      // JSON leaves out an undefined description.
      const description = match[2]?.trim() || undefined;
      return [
        {
          timestamp: entry.timestamp,
          reason: match[1],
          description,
          lineRef: lineRef(entry),
        },
      ];
    }),
    serviceDownGaps: outages.filter(({ down }) => down.day === day).map(describeOutage),
  }));
  return { days, suspiciousFlows };
}

/** A line without a time of its own takes that of the line before it, also across files. */
export function parseLogContent(
  fileName: string,
  content: string,
  previous?: LogEntry,
): LogEntry[] {
  const { day } = parseLogFileName(fileName)!;
  const [fileYear, fileMonth] = day.split("-").map(Number);
  let time = {
    timestampMs: previous?.timestampMs ?? Date.parse(day),
    timestamp: previous?.timestamp ?? `${day} 00:00:00.000`,
  };

  const lines = content.split(/\r?\n/u);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines.map((text, index) => {
    const match = LOG_LINE_PATTERN.exec(text);
    if (match) {
      const [month, date, hour, minute, second, millis] = match.slice(1, 7).map(Number);
      // A repeat summary carries the previous line's time, so a 12-31 line can open the 01-01 file.
      const year = month > fileMonth ? fileYear - 1 : fileYear;
      time = {
        timestampMs: Date.UTC(year, month - 1, date, hour, minute, second, millis),
        timestamp: `${year}-${text.slice(0, 18)}`,
      };
    }
    return { file: fileName, line: index + 1, day, ...time, message: match?.[7] ?? text };
  });
}

export type ScanResult = ReturnType<typeof scanMirror>;

export function scanMirror(options: {
  dir: string;
  since?: string;
  until?: string;
  gapSeconds?: number;
}) {
  const mirrorDir = path.resolve(options.dir);
  const { gapSeconds = 180 } = options;
  let { since, until } = options;
  if (!Number.isFinite(gapSeconds) || gapSeconds <= 0) {
    throw new Error(`--gap-seconds must be a positive number, got ${gapSeconds}`);
  }
  for (const [name, date] of Object.entries({ since, until })) {
    if (date !== undefined && !isValidDate(date)) {
      throw new Error(`Invalid --${name} date (expected YYYY-MM-DD): ${date}`);
    }
  }

  const files = listLocalLogFiles(mirrorDir).map(({ name }) => ({
    name,
    ...parseLogFileName(name)!,
  }));
  const newestDay = files.at(-1)?.day;
  if (newestDay) {
    until ??= newestDay;
    since ??= readLastReviewed(mirrorDir) ?? subtractDays(newestDay, 7);
  }
  const selected = files.filter(({ day }) => day >= since! && day <= until!);

  const entries: LogEntry[] = [];
  for (const { name, compressed } of selected) {
    const raw = readFileSync(path.join(mirrorDir, name));
    const content = (compressed ? gunzipSync(raw) : raw).toString("utf8");
    for (const entry of parseLogContent(name, content, entries.at(-1))) entries.push(entry);
  }

  return {
    mirrorDir,
    since: since ?? null,
    until: until ?? null,
    gapSeconds,
    filesScanned: selected.map(({ name }) => name),
    ...analyzeEntries(entries, gapSeconds),
  };
}
