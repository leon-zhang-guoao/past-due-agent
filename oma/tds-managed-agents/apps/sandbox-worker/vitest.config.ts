import { defineConfig } from "vitest/config";

// The sandbox worker runs in Node, not the root Cloudflare test pool.
export default defineConfig({
  root: import.meta.dirname,
  test: { pool: "threads", include: ["src/**/*.test.ts"] },
});
