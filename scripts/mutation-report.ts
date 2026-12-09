/**
 * Summarises a Stryker JSON report per service module.
 *
 *   tsx scripts/mutation-report.ts                  scores per module
 *   tsx scripts/mutation-report.ts --min 85         exit 1 if a module scores lower
 *   tsx scripts/mutation-report.ts --survivors src/services/import-service
 *                                                   list live mutants under a path
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

type Status =
  | "Killed"
  | "Survived"
  | "NoCoverage"
  | "Timeout"
  | "CompileError"
  | "RuntimeError"
  | "Ignored"
  | "Pending";

type Position = { line: number; column: number };

type Mutant = {
  mutatorName: string;
  replacement?: string;
  status: Status;
  location: { start: Position; end: Position };
};

type Report = {
  files: Record<string, { source: string; mutants: Mutant[] }>;
};

const { values } = parseArgs({
  options: {
    report: { type: "string", default: "reports/mutation/mutation.json" },
    min: { type: "string" },
    survivors: { type: "string" },
  },
});

const minimum = values.min === undefined ? undefined : Number(values.min);
if (minimum !== undefined && !Number.isFinite(minimum)) {
  throw new Error(`--min must be a number, got ${values.min}`);
}

const report = JSON.parse(readFileSync(values.report, "utf8")) as Report;
const files = Object.entries(report.files).map(([path, file]) => ({
  path: path.replace(/^.*?(?=src\/)/, ""),
  ...file,
}));

const moduleOf = (path: string) =>
  path.match(/^src\/services\/[^/]+/)?.[0] ?? path;

function score(mutants: Mutant[]) {
  const count = (status: Status) =>
    mutants.filter((mutant) => mutant.status === status).length;
  const detected = count("Killed") + count("Timeout");
  const live = count("Survived") + count("NoCoverage");
  return {
    detected,
    survived: count("Survived"),
    noCoverage: count("NoCoverage"),
    excluded: count("CompileError") + count("RuntimeError") + count("Ignored"),
    score: detected + live === 0 ? 100 : (100 * detected) / (detected + live),
  };
}

if (values.survivors) {
  const prefix = values.survivors;
  for (const file of files.filter((entry) => entry.path.startsWith(prefix))) {
    const lines = file.source.split("\n");
    const live = file.mutants
      .filter((m) => m.status === "Survived" || m.status === "NoCoverage")
      .sort((a, b) => a.location.start.line - b.location.start.line);
    for (const mutant of live) {
      const { start, end } = mutant.location;
      const original =
        start.line === end.line
          ? lines[start.line - 1].slice(start.column - 1, end.column - 1)
          : `${lines[start.line - 1].slice(start.column - 1)}…`;
      const replacement = (mutant.replacement ?? "").replace(/\s+/g, " ");
      console.log(
        [
          `${file.path}:${start.line}:${start.column}`,
          mutant.status === "NoCoverage" ? "NoCoverage" : "Survived",
          mutant.mutatorName,
          `${clip(original.trim())} -> ${clip(replacement)}`,
        ].join("\t"),
      );
    }
  }
} else {
  const modules = new Map<string, Mutant[]>();
  for (const file of files) {
    const key = moduleOf(file.path);
    modules.set(key, [...(modules.get(key) ?? []), ...file.mutants]);
  }
  const rows = [...modules].map(([name, mutants]) => ({ name, ...score(mutants) }));
  rows.push({ name: "all", ...score([...modules.values()].flat()) });
  console.log(["module", "score", "detected", "survived", "no-cov", "excluded"].join("\t"));
  for (const row of rows) {
    console.log(
      [row.name, row.score.toFixed(2), row.detected, row.survived, row.noCoverage, row.excluded].join("\t"),
    );
  }
  if (minimum !== undefined) {
    const failing = rows.filter((row) => row.name !== "all" && row.score < minimum);
    if (failing.length > 0) {
      console.error(`Below ${minimum}%: ${failing.map((row) => row.name).join(", ")}`);
      process.exitCode = 1;
    }
  }
}

function clip(text: string) {
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}
