import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 10_000,
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["src/**"],
      exclude: [
        "src/fleets/sa7/vendor/**",
        "src/fleets/nuvio/snapshot/**",
        "src/fleets/vega/providers-baseline/**",
      ],
      // Baseline measured 74.09% lines/statements, 84.38% functions, 73.89%
      // branches excluding vendored upstream snapshots; keep a small floor.
      thresholds: {
        lines: 72,
        statements: 72,
        functions: 82,
        branches: 72,
      },
    },
  },
});
