// Temporal Worker is an on-premise Node process. Keep its tests out of the
// root Cloudflare pool so they exercise the same runtime module graph as the
// deployed worker.
//
// Run with: pnpm --filter @open-managed-agents/workflow-temporal-worker test
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: import.meta.dirname,
  test: {
    pool: "threads",
    include: ["src/**/*.test.ts"],
    testTimeout: 30_000,
  },
});
