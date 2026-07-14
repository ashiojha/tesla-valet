import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup.ts"],
    fileParallelism: false, // both test files share one SQLite file
  },
  resolve: { alias: { "@": path.resolve(__dirname) } },
});
