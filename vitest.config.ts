import { configDefaults, defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "server-only": path.resolve(import.meta.dirname, "node_modules/server-only/empty.js"),
    },
  },
  test: {
    environment: "node",
    env: {
      DATABASE_URL: ":memory:",
    },
    exclude: [...configDefaults.exclude, "tests/e2e/**", ".next/**", ".stryker-tmp/**"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      exclude: ["src/test/**", "src/**/test-support.ts"],
      thresholds: {
        lines: 86.76,
      },
    },
  },
});
