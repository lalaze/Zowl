const ledgerCore = [
  "ledger-transaction",
  "deduplication-service",
  "import-service",
  "notification-capture-service",
  "transaction-service",
  "categorization-service",
];

/** @type {import("@stryker-mutator/api/core").PartialStrykerOptions} */
const config = {
  testRunner: "vitest",
  vitest: { pool: "forks", configFile: "vitest.config.ts" },
  checkers: ["typescript"],
  tsconfigFile: "tsconfig.json",
  coverageAnalysis: "perTest",
  mutate: [
    ...ledgerCore.map((service) => `src/services/${service}/**/*.ts`),
    "!src/services/**/*.test.ts",
    "!src/services/**/test-support.ts",
  ],
  reporters: ["clear-text", "progress", "html", "json"],
  jsonReporter: { fileName: "reports/mutation/mutation.json" },
  htmlReporter: { fileName: "reports/mutation/mutation.html" },
  thresholds: { high: 85, low: 70, break: 97 },
  tempDirName: ".stryker-tmp",
  incremental: true,
  incrementalFile: "reports/stryker-incremental.json",
  // Copy only what the unit tests read into the sandbox; mobile/ alone holds
  // thousands of files and sockets that cannot be copied.
  ignorePatterns: [
    "/*",
    "!/src",
    "!/drizzle",
    "!/package.json",
    "!/tsconfig.json",
    "!/vitest.config.ts",
    "!/next-env.d.ts",
  ],
};

export default config;
