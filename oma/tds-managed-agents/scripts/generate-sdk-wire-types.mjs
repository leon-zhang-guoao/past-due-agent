import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const modules = [
  ["types", "api-types"],
  ["evals", "evals"],
  ["ask-oma-builder", "ask-oma-builder"],
  ["ask-oma", "ask-oma"],
  ["deepagents", "deepagents"],
  ["skill-references", "skill-references"],
  ["model-pricing", "model-pricing"],
];
const extraModules = [
  ["packages/eval-core/src/trajectory/types.ts", "trajectory"],
  ["packages/agent-packages/src/types.ts", "agent-packages"],
];
const generatedDir = resolve(root, "packages/sdk/src/generated");
const check = process.argv.includes("--check");

for (const [sourceFile, targetName] of [
  ...modules.map(([sourceName, targetName]) => [`packages/api-types/src/${sourceName}.ts`, targetName]),
  ...extraModules,
]) {
  const sourcePath = resolve(root, sourceFile);
  const targetPath = resolve(generatedDir, `${targetName}.ts`);
  const source = await readFile(sourcePath, "utf8");
  const portable = source.replaceAll('from "@open-managed-agents/api-types"', 'from "./api-types.js"');
  const generated = `// @generated — do not edit directly.\n// Source: ${sourceFile}\n\n${portable}`;
  if (check) {
    let current;
    try { current = await readFile(targetPath, "utf8"); }
    catch { console.error(`Missing generated SDK wire types: ${targetPath}`); process.exitCode = 1; continue; }
    if (current !== generated) {
      console.error("Generated SDK wire types are stale. Run `pnpm --filter @openma/sdk build` to regenerate them.");
      process.exitCode = 1;
    }
  } else {
    await mkdir(generatedDir, { recursive: true });
    await writeFile(targetPath, generated, "utf8");
  }
}
