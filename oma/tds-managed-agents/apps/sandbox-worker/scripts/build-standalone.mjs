#!/usr/bin/env node
/**
 * Build the worker into one Node 22 ESM file.  This deliberately bundles the
 * OMA workspace libraries so the deployed worker never resolves a monorepo
 * path or runs pnpm.  OpenShell itself remains a host dependency.
 */
import { build } from "esbuild";
import { mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

const appDir = resolve(import.meta.dirname, "..");
const outDir = resolve(appDir, "dist");

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

await build({
  absWorkingDir: appDir,
  entryPoints: ["src/index.ts"],
  outfile: "dist/oma-sandbox-worker.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: false,
  legalComments: "linked",
  banner: {
    js: "// Open Managed Agents sandbox-worker standalone runtime. Node.js 22+.\n",
  },
});

console.log(`Built ${resolve(outDir, "oma-sandbox-worker.mjs")}`);
