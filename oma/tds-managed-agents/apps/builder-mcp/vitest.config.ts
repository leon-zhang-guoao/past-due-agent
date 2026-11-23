import { defineConfig } from "vitest/config";

export default defineConfig({
  root: import.meta.dirname,
  test: {
    pool: "threads",
    include: ["src/**/*.test.ts"],
  },
});
